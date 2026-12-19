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
// Limits of the triage state, in UTF-16 code units. Together with the issue line, they keep
// the state under about 2,900 characters. Measured on Markdown Studio issues, that is about
// 1,200 tokens at 2.5 characters per token, well inside the 4,096-token window of
// strands-decider:2b, the smallest model. Ollama does not report an overflow.
const MAX_EXCERPT_LENGTH = 1500;
const MAX_LABELS_LENGTH = 500;
const MAX_RELATIONS_LENGTH = 600;
const MAX_REFERENCES = 20;
// Bundled profile: strands-decider:2b answers first, uncertain answers go to d3:4b,
// and the cascade abstains when both stay below a margin of 0.3.
const TASK_ROUTE_CASCADE = { id: 'engineering.task-route.cascade', version: 1 };
// A readiness answer needs review when the gap between its two most likely answers is
// below this margin, the same measure that Verdict Kit cascades use. Set from the dev
// split in docs/evaluation.md: with d3:4b it reviews only the hardest record, and it
// catches the near-ties of nimble:9b and nemotron-3.5-decision:8b.
const MIN_MARGIN = 0.2;
// Rules for engine.gate(), which runs locally and calls no model. An answer without a
// complete probability distribution needs review too. Large work always does.
const ACCEPT_POLICY = {
  choice: {
    readiness: { allow: ['ready', 'needs_design', 'waits'], min_margin: MIN_MARGIN },
    effort: { allow: ['small', 'medium'], review: ['large'] },
  },
};
const REFERENCE_STATES = ['open', 'closed', 'unknown'];
const REPO_PATTERN = /^[\w.-]+\/[\w.-]+$/;
// Optional. Raises the GitHub search limit and allows private repositories.
const GITHUB_TOKEN = process.env['GITHUB_TOKEN']?.trim() || null;

interface Reference {
  number: number;
  state: string;
}

// The app finds the relations in the issue bodies. See src/app/relations.ts.
interface Relations {
  dependsOn: Reference[];
  neededBy: number[];
  related: Reference[];
}

interface TriageIssue {
  number: number;
  title: string;
  labels: string[];
  excerpt: string;
  relations: Relations;
}

class BadRequest extends Error {}

// The triage questions live in a versioned template, templates/issue-atlas.triage.v2.json.
// To change them, add a new version of the file and raise TRIAGE_TEMPLATE.version.
const TRIAGE_TEMPLATE = { id: 'issue-atlas.triage', version: 2 };
// d3:4b and nemotron-3.5-decision:8b answer the same triage questions at the same time.
// See config/routing/issue-atlas.triage.consensus.v3.json and docs/evaluation.md.
const TRIAGE_CONSENSUS = { id: 'issue-atlas.triage.consensus', version: 3 };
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
    `[verdict-api] Consensus profile ${TRIAGE_CONSENSUS.id}@${TRIAGE_CONSENSUS.version} is missing. Copy config/routing/issue-atlas.triage.consensus.v3.json into DECISION_ROUTING_DIR, or unset it.`,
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

function readNumbers(value: unknown): number[] {
  return Array.isArray(value)
    ? value.filter((n): n is number => Number.isInteger(n)).slice(0, MAX_REFERENCES)
    : [];
}

function readReferences(value: unknown): Reference[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter(
      (item): item is Reference =>
        Number.isInteger(item?.number) && REFERENCE_STATES.includes(item?.state),
    )
    .slice(0, MAX_REFERENCES)
    .map(({ number, state }) => ({ number, state }));
}

/** Reads the optional relations. Missing or malformed parts count as no relations. */
function readRelations(value: unknown): Relations {
  const record =
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  return {
    dependsOn: readReferences(record['dependsOn']),
    neededBy: readNumbers(record['neededBy']),
    related: readReferences(record['related']),
  };
}

function readIssue(value: unknown): TriageIssue {
  if (typeof value !== 'object' || value === null) {
    throw new BadRequest('Each issue must be an object.');
  }
  const { number, title, labels, excerpt, relations } = value as Record<string, unknown>;
  if (!Number.isInteger(number) || typeof title !== 'string' || title.trim() === '') {
    throw new BadRequest('Each issue needs an integer number and a title.');
  }
  return {
    number: number as number,
    title: title.slice(0, 300),
    labels: Array.isArray(labels) ? labels.filter((l): l is string => typeof l === 'string') : [],
    excerpt: typeof excerpt === 'string' ? excerpt.slice(0, MAX_EXCERPT_LENGTH) : '',
    relations: readRelations(relations),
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
  const readiness = result.answers['readiness'];
  const effort = result.answers['effort'];
  const probabilities = probabilitiesOf(readiness);
  const margin = marginOf(probabilities);
  const answers: Record<string, JsonValue> = {};
  for (const [name, answer] of [
    ['readiness', readiness],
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
    readiness: readiness?.type === 'choice' ? readiness.choice : null,
    probabilities,
    margin,
    effort: effort?.type === 'choice' ? effort.choice : null,
    gate: { action: gate.action, reasons: gate.reasons },
  };
}

function describeReferences(references: Reference[]): string {
  return references.map(({ number, state }) => `#${number} (${state})`).join(', ') || 'none';
}

/**
 * The relations as one sentence per kind, the form measured on Markdown Studio issues, such as
 * "Depends on: #193 (open). Needed by: none. Related: #187 (closed)."
 */
function describeRelations(relations: Relations): string {
  const neededBy = relations.neededBy.map((number) => ({ number, state: 'open' }));
  return [
    `Depends on: ${describeReferences(relations.dependsOn)}.`,
    `Needed by: ${describeReferences(neededBy)}.`,
    `Related: ${describeReferences(relations.related)}.`,
  ].join(' ');
}

function triageState(issue: TriageIssue): JsonValue {
  return {
    issue: `#${issue.number} ${issue.title}`,
    labels: issue.labels.join(', ').slice(0, MAX_LABELS_LENGTH),
    relations: describeRelations(issue.relations).slice(0, MAX_RELATIONS_LENGTH),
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
// labels only: "agreed" needs the same readiness and effort from every member that answered.
async function secondOpinion(body: unknown, signal: AbortSignal) {
  const [issue] = readIssues({ issues: [(body as { issue?: unknown } | null)?.issue] });
  const { consensus, status, result, members } = await engine.consensus(
    { consensus: TRIAGE_CONSENSUS, state: triageState(issue) },
    { signal },
  );
  const readiness = result?.answers['readiness'];
  const effort = result?.answers['effort'];
  return {
    consensus: `${consensus.id}@${consensus.version}`,
    status,
    readiness: readiness?.type === 'choice' ? readiness.choice : null,
    effort: effort?.type === 'choice' ? effort.choice : null,
    members: members.map(({ model, outcome, answers }) => ({
      model,
      outcome,
      readiness: choiceOf(answers?.['readiness']),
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
