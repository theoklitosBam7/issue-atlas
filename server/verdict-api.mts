// Small HTTP API that runs the Verdict Kit SDK for the Angular app.
// The SDK reads process.env and local files, so it must run in Node, not in the browser.
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createDecisionEngine, DecisionError } from '@theoklitosbam7/verdict-kit';
import type { DecisionQuestions, DecisionResponse, JsonValue } from '@theoklitosbam7/verdict-kit';
import { GitHubError, SEARCH_MAX_PAGE, searchOpenIssues } from './github-search.mts';

type DecisionAnswer = DecisionResponse['answers'][string];

const PORT = Number(process.env['ATLAS_API_PORT'] ?? 3333);
const MAX_BODY_BYTES = 256 * 1024;
const MAX_ISSUES_PER_REQUEST = 20;
const MAX_EXCERPT_LENGTH = 1500;
// Bundled profile: strands-decider:2b answers first, uncertain answers go to d3:4b,
// and the cascade abstains when both stay below a margin of 0.3.
const TASK_ROUTE_CASCADE = { id: 'engineering.task-route.cascade', version: 1 };
// A lane suggestion needs review when the gap between its two most likely lanes is
// below this margin, the same measure that Verdict Kit cascades use.
const MIN_LANE_MARGIN = 0.3;
// Rules for engine.gate(), which runs locally and calls no model. A lane answer without a
// complete probability distribution needs review too. Large work always does.
const ACCEPT_POLICY = {
  choice: {
    lane: { allow: ['now', 'next', 'later'], min_margin: MIN_LANE_MARGIN },
    effort: { allow: ['small', 'medium'], review: ['large'] },
  },
};
const REPO_PATTERN = /^[\w.-]+\/[\w.-]+$/;
// Optional. Raises the GitHub search limit and allows private repositories.
const GITHUB_TOKEN = process.env['GITHUB_TOKEN']?.trim() || null;

const TRIAGE_QUESTIONS: DecisionQuestions = {
  lane: {
    type: 'choice',
    instructions:
      'You plan the roadmap of a software project. Decide when the team should work on this open issue.',
    criteria: {
      now: 'Blocks users, fixes core editing, or unlocks other planned work. Do it this cycle.',
      next: 'Clear user value with a known design. Do it after the current cycle.',
      later: 'Nice to have, exploratory, process-only, or depends on other work first.',
    },
  },
  effort: {
    type: 'choice',
    instructions: 'Estimate the size of the work that the issue describes.',
    criteria: {
      small: 'A focused change in one area, about a day of work.',
      medium: 'Several files or one new component, a few days of work.',
      large: 'A cross-cutting change, a migration, or a new subsystem.',
    },
  },
};

interface TriageIssue {
  number: number;
  title: string;
  labels: string[];
  excerpt: string;
}

class BadRequest extends Error {}

const engine = createDecisionEngine({ env: process.env });

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) {
      throw new BadRequest('Request body is too large.');
    }
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new BadRequest('Request body is not valid JSON.');
  }
}

function readIssue(value: unknown): TriageIssue {
  if (typeof value !== 'object' || value === null) {
    throw new BadRequest('Each issue must be an object.');
  }
  const { number, title, labels, excerpt } = value as Record<string, unknown>;
  if (!Number.isInteger(number) || typeof title !== 'string' || title.trim() === '') {
    throw new BadRequest('Each issue needs an integer number and a title.');
  }
  return {
    number: number as number,
    title: title.slice(0, 300),
    labels: Array.isArray(labels) ? labels.filter((l): l is string => typeof l === 'string') : [],
    excerpt: typeof excerpt === 'string' ? excerpt.slice(0, MAX_EXCERPT_LENGTH) : '',
  };
}

function readIssues(body: unknown): TriageIssue[] {
  const issues = (body as { issues?: unknown } | null)?.issues;
  if (!Array.isArray(issues) || issues.length === 0 || issues.length > MAX_ISSUES_PER_REQUEST) {
    throw new BadRequest(`Send 1 to ${MAX_ISSUES_PER_REQUEST} issues.`);
  }
  return issues.map(readIssue);
}

// Probabilities are optional: report them only when the provider returned them.
// The model's own `confidence` field has no defined meaning across providers, so it is not used.
function probabilitiesOf(answer: DecisionAnswer | undefined): Record<string, number> | null {
  const value = answer?.['probabilities'];
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const entries = Object.entries(value).filter(
    (entry): entry is [string, number] => typeof entry[1] === 'number',
  );
  return Object.fromEntries(entries);
}

/** The gap between the two most likely answers, or null without a full distribution. */
function marginOf(probabilities: Record<string, number> | null): number | null {
  const values = Object.values(probabilities ?? {}).sort((a, b) => b - a);
  return values.length < 2 ? null : values[0] - values[1];
}

function summarize(result: DecisionResponse) {
  const lane = result.answers['lane'];
  const effort = result.answers['effort'];
  const laneProbabilities = probabilitiesOf(lane);
  const margin = marginOf(laneProbabilities);
  const answers: Record<string, JsonValue> = {};
  for (const [name, answer] of [
    ['lane', lane],
    ['effort', effort],
  ] as const) {
    if (answer !== undefined) {
      answers[name] = answer;
    }
  }
  const gate = engine.gate({ answers, policy: ACCEPT_POLICY });
  return {
    provider: result.provider,
    model: result.model ?? null,
    lane: lane?.type === 'choice' ? lane.choice : null,
    laneProbabilities,
    margin,
    effort: effort?.type === 'choice' ? effort.choice : null,
    gate: { action: gate.action, reasons: gate.reasons },
  };
}

async function triage(body: unknown, signal: AbortSignal) {
  const issues = readIssues(body);
  const { results } = await engine.batch(
    {
      states: issues.map((issue) => ({
        issue: `#${issue.number} ${issue.title}`,
        labels: issue.labels.join(', '),
        description: issue.excerpt,
      })),
      questions: TRIAGE_QUESTIONS,
      concurrency: 2,
      failure_mode: 'partial',
    },
    { signal },
  );
  // Batch results keep input order, so the position maps back to the issue.
  // A partial batch wraps each result as { index, status, result | code }.
  return {
    verdicts: results.map((item, position) => {
      const number = issues[position].number;
      if (!('status' in item)) {
        return { number, status: 'ok', ...summarize(item) };
      }
      return item.status === 'ok'
        ? { number, status: 'ok', ...summarize(item.result) }
        : { number, status: 'error', code: item.code };
    }),
  };
}

async function firstStep(body: unknown, signal: AbortSignal) {
  const [issue] = readIssues({ issues: [(body as { issue?: unknown } | null)?.issue] });
  const { cascade, status, result, stages } = await engine.cascade(
    {
      cascade: TASK_ROUTE_CASCADE,
      state: { task: issue.title, context: issue.excerpt || `Labels: ${issue.labels.join(', ')}` },
    },
    { signal },
  );
  // "abstained" means no reliable answer, not a decision.
  const route = result?.answers['route'];
  return {
    cascade: `${cascade.id}@${cascade.version}`,
    status,
    provider: result?.provider ?? null,
    model: result?.model ?? null,
    step: route?.type === 'choice' ? route.choice : null,
    probabilities: probabilitiesOf(route),
    stages: stages.map(({ model, outcome, margin }) => ({
      model,
      outcome,
      margin: margin ?? null,
    })),
  };
}

function readSearchParams(url: URL): { repo: string; page: number } {
  const repo = url.searchParams.get('repo') ?? '';
  const page = Number(url.searchParams.get('page') ?? '1');
  if (!REPO_PATTERN.test(repo)) {
    throw new BadRequest('repo must have the form owner/name.');
  }
  if (!Number.isInteger(page) || page < 1 || page > SEARCH_MAX_PAGE) {
    throw new BadRequest(`page must be an integer from 1 to ${SEARCH_MAX_PAGE}.`);
  }
  return { repo, page };
}

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const controller = new AbortController();
  response.on('close', () => {
    if (!response.writableFinished) {
      controller.abort();
    }
  });

  const url = new URL(request.url ?? '/', 'http://localhost');
  const route = `${request.method} ${url.pathname}`;
  try {
    if (route === 'GET /api/github/issues') {
      const { repo, page } = readSearchParams(url);
      sendJson(response, 200, await searchOpenIssues(repo, page, GITHUB_TOKEN, controller.signal));
    } else if (route === 'GET /api/verdict/status') {
      sendJson(response, 200, await engine.providers({ signal: controller.signal }));
    } else if (route === 'POST /api/verdict/triage') {
      sendJson(response, 200, await triage(await readJson(request), controller.signal));
    } else if (route === 'POST /api/verdict/first-step') {
      sendJson(response, 200, await firstStep(await readJson(request), controller.signal));
    } else {
      sendJson(response, 404, { error: 'not_found', message: `No route for ${route}.` });
    }
  } catch (error) {
    if (error instanceof GitHubError) {
      sendJson(response, error.status, { error: error.code, message: error.message });
    } else if (error instanceof BadRequest) {
      sendJson(response, 400, { error: 'invalid_request', message: error.message });
    } else if (error instanceof DecisionError) {
      sendJson(response, 502, { error: error.code, message: error.message });
    } else {
      console.error(
        '[verdict-api] unexpected error:',
        error instanceof Error ? error.message : error,
      );
      sendJson(response, 500, { error: 'internal', message: 'Unexpected server error.' });
    }
  }
}

const server = createServer((request, response) => void handle(request, response));

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(
      `[verdict-api] Port ${PORT} is in use. Stop the other process, or set ATLAS_API_PORT in .env and change the target in proxy.conf.json.`,
    );
  } else {
    console.error(`[verdict-api] Could not start: ${error.message}`);
  }
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  const github = GITHUB_TOKEN === null ? 'without a GitHub token' : 'with a GitHub token';
  console.error(`[verdict-api] listening on http://127.0.0.1:${PORT}, ${github}`);
});
