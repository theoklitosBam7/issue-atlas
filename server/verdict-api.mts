// Small HTTP API that runs the Verdict Kit SDK for the Angular app.
// The SDK reads process.env and local files, so it must run in Node, not in the browser.
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createDecisionEngine, DecisionError } from '@theoklitosbam7/verdict-kit';
import type { DecisionResponse, JsonValue } from '@theoklitosbam7/verdict-kit';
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

interface TriageIssue {
  number: number;
  title: string;
  labels: string[];
  excerpt: string;
}

class BadRequest extends Error {}

// The triage questions live in a versioned template, templates/issue-atlas.triage.v1.json.
// To change them, add a new version of the file and raise TRIAGE_TEMPLATE.version.
const TRIAGE_TEMPLATE = { id: 'issue-atlas.triage', version: 1 };
// d3:4b and strands-decider:2b answer the same triage questions at the same time.
// See config/routing/issue-atlas.triage.consensus.v1.json.
const TRIAGE_CONSENSUS = { id: 'issue-atlas.triage.consensus', version: 1 };
const TRIAGE_CONCURRENCY = 2;
const PROJECT_TEMPLATE_DIR = fileURLToPath(new URL('../templates/', import.meta.url));
const PROJECT_ROUTING_DIR = fileURLToPath(new URL('../config/routing/', import.meta.url));

// Load the project's templates and routing profiles unless the operator chose other directories.
const engine = createDecisionEngine({
  env: {
    ...process.env,
    DECISION_TEMPLATE_DIR: process.env['DECISION_TEMPLATE_DIR'] || PROJECT_TEMPLATE_DIR,
    DECISION_ROUTING_DIR: process.env['DECISION_ROUTING_DIR'] || PROJECT_ROUTING_DIR,
  },
});

type Identity = { id: string; version: number };
const hasProfile = (list: Identity[], wanted: Identity) =>
  list.some(({ id, version }) => id === wanted.id && version === wanted.version);

if (!hasProfile(engine.templates().templates, TRIAGE_TEMPLATE)) {
  console.error(
    `[verdict-api] Template ${TRIAGE_TEMPLATE.id}@${TRIAGE_TEMPLATE.version} is missing. Copy templates/issue-atlas.triage.v1.json into DECISION_TEMPLATE_DIR, or unset it.`,
  );
  process.exit(1);
}
if (!hasProfile(engine.profiles().consensuses, TRIAGE_CONSENSUS)) {
  console.error(
    `[verdict-api] Consensus profile ${TRIAGE_CONSENSUS.id}@${TRIAGE_CONSENSUS.version} is missing. Copy config/routing/issue-atlas.triage.consensus.v1.json into DECISION_ROUTING_DIR, or unset it.`,
  );
  process.exit(1);
}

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

/** The optional per-call model override. Verdict Kit checks it against the allowlist. */
function readModel(body: unknown): string | undefined {
  const model = (body as { model?: unknown } | null)?.model;
  if (model === undefined) {
    return undefined;
  }
  if (typeof model !== 'string' || model.length === 0 || model.length > 256) {
    throw new BadRequest('model must be a model name.');
  }
  return model;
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

function triageState(issue: TriageIssue): JsonValue {
  return {
    issue: `#${issue.number} ${issue.title}`,
    labels: issue.labels.join(', ').slice(0, 2000),
    description: issue.excerpt,
  };
}

/** Validates one issue against the template, then asks the model. Errors stay per issue. */
async function triageOne(issue: TriageIssue, model: string | undefined, signal: AbortSignal) {
  const state = triageState(issue);
  const template = `${TRIAGE_TEMPLATE.id}@${TRIAGE_TEMPLATE.version}`;
  const { valid } = await engine.validate({ template: TRIAGE_TEMPLATE, state });
  if (!valid) {
    return { number: issue.number, status: 'error', code: 'invalid_state', template };
  }
  try {
    const { result } = await engine.run({ template: TRIAGE_TEMPLATE, state, model }, { signal });
    return { number: issue.number, status: 'ok', template, ...summarize(result) };
  } catch (error) {
    if (signal.aborted || !(error instanceof DecisionError)) {
      throw error;
    }
    return { number: issue.number, status: 'error', code: error.code, template };
  }
}

async function triage(body: unknown, signal: AbortSignal) {
  const issues = readIssues(body);
  const model = readModel(body);
  // Results keep the input order, whatever order the calls finish in.
  const verdicts: Awaited<ReturnType<typeof triageOne>>[] = new Array(issues.length);
  let next = 0;
  const worker = async () => {
    while (next < issues.length) {
      const index = next++;
      verdicts[index] = await triageOne(issues[index], model, signal);
    }
  };
  await Promise.all(Array.from({ length: Math.min(TRIAGE_CONCURRENCY, issues.length) }, worker));
  return { verdicts };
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

function choiceOf(value: string | boolean | number | undefined): string | null {
  return typeof value === 'string' ? value : null;
}

// The members' probabilities are not calibrated against each other, so the answer compares
// labels only: "agreed" needs the same lane and effort from every member that answered.
async function secondOpinion(body: unknown, signal: AbortSignal) {
  const [issue] = readIssues({ issues: [(body as { issue?: unknown } | null)?.issue] });
  const { consensus, status, result, members } = await engine.consensus(
    { consensus: TRIAGE_CONSENSUS, state: triageState(issue) },
    { signal },
  );
  const lane = result?.answers['lane'];
  const effort = result?.answers['effort'];
  return {
    consensus: `${consensus.id}@${consensus.version}`,
    status,
    lane: lane?.type === 'choice' ? lane.choice : null,
    effort: effort?.type === 'choice' ? effort.choice : null,
    members: members.map(({ model, outcome, answers }) => ({
      model,
      outcome,
      lane: choiceOf(answers?.['lane']),
      effort: choiceOf(answers?.['effort']),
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
    } else if (route === 'POST /api/verdict/second-opinion') {
      sendJson(response, 200, await secondOpinion(await readJson(request), controller.signal));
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
