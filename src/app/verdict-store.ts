import { Injectable, computed, inject, signal } from '@angular/core';
import { IssueStore } from './issue-store';
import { Issue, LANE_FOR_PRIORITY, PLANNED_LANES, PlannedLane, Priority, excerpt } from './models';
import { Relations } from './relations';

const API = '/api/verdict';
// Small batches let the progress bar move while the model works.
const BATCH_SIZE = 4;
const EXCERPT_LENGTH = 1500;
const RESULTS_KEY_PREFIX = 'issue-atlas:verdict:';
const MODEL_KEY = 'issue-atlas:model';
const OPINION_STATUSES: readonly SecondOpinion['status'][] = ['agreed', 'disagreed', 'no_quorum'];
// Same value as MIN_MARGIN in server/verdict-api.mts, the gate's margin.
export const MIN_MARGIN = 0.2;
const GATE_ACTIONS: readonly GateAction[] = ['allow', 'review', 'block'];

export type VerdictStatus = 'checking' | 'ready' | 'offline';
export type GateAction = 'allow' | 'review' | 'block';
export type Readiness = 'ready' | 'needs_design' | 'waits';

export const READINESS: readonly Readiness[] = ['ready', 'needs_design', 'waits'];
export const READINESS_NAMES: Record<Readiness, string> = {
  ready: 'ready',
  needs_design: 'needs design',
  waits: 'waits',
};

/** A triage result as the browser saves it. */
interface SavedSuggestion {
  // The model's readiness answer. Results of template v1 have none.
  readiness?: Readiness | null;
  // Only results of template v1 have a lane, which the model chose.
  lane?: PlannedLane | null;
  // Probabilities of the model's answer, present only when the provider returned them.
  probabilities: Record<string, number> | null;
  effort: string | null;
  model: string;
  // Template ID and version, such as "issue-atlas.triage@2".
  template: string | null;
  // Gap between the two most likely answers, or null without probabilities.
  margin: number | null;
  // Verdict Kit gate outcome. Only "allow" suggestions are accepted in bulk.
  gate: GateAction;
}

export interface Suggestion extends SavedSuggestion {
  readiness: Readiness | null;
  // The suggested lane. For a readiness answer, laneFor computes it each time the issue is
  // read, so a lane follows later changes to the priority and the blockers.
  lane: PlannedLane;
}

export interface CascadeStage {
  model: string;
  outcome: string;
  margin: number | null;
}

export interface FirstStep {
  // "abstained" means no model was sure enough; step is then null.
  status: 'accepted' | 'abstained';
  step: string | null;
  probability: number | null;
  model: string | null;
  cascade: string;
  stages: CascadeStage[];
}

export interface OpinionMember {
  model: string;
  // "ok", "budget", or a Verdict Kit error code.
  outcome: string;
  readiness?: string | null;
  // Only saved second opinions of template v1 have a lane.
  lane?: string | null;
  effort: string | null;
}

export interface SecondOpinion {
  // "agreed" means every model that answered gave the same readiness and effort.
  status: 'agreed' | 'disagreed' | 'no_quorum';
  effort: string | null;
  consensus: string;
  members: OpinionMember[];
}

interface TriageVerdict {
  number: number;
  status: 'ok' | 'error';
  provider?: string;
  model?: string | null;
  readiness?: string | null;
  probabilities?: Record<string, number> | null;
  margin?: number | null;
  effort?: string | null;
  template?: string;
  gate?: { action: GateAction };
  code?: string;
}

/**
 * A suggestion can be accepted in bulk when the gate allows it, unless it would move an
 * issue with a confirmed blocker into Now.
 */
export function isConfident(suggestion: Suggestion, blockers: number[]): boolean {
  return suggestion.gate === 'allow' && !(suggestion.lane === 'now' && blockers.length > 0);
}

/**
 * The lane rule. Priority sets the starting lane, and a confirmed open blocker or a "waits"
 * answer moves the issue to Later. "needs_design" moves an issue from Now to Next. The
 * readiness answer never moves an issue into an earlier lane.
 */
export function laneFor(priority: Priority, blockers: number[], readiness: Readiness): PlannedLane {
  if (blockers.length > 0 || readiness === 'waits') {
    return 'later';
  }
  const lane = LANE_FOR_PRIORITY[priority];
  return readiness === 'needs_design' && lane === 'now' ? 'next' : lane;
}

function isPlannedLane(value: unknown): value is PlannedLane {
  return PLANNED_LANES.includes(value as PlannedLane);
}

function isReadiness(value: unknown): value is Readiness {
  return READINESS.includes(value as Readiness);
}

interface Results {
  suggestions: Map<number, SavedSuggestion>;
  steps: Map<number, FirstStep>;
  opinions: Map<number, SecondOpinion>;
}

export interface Drift {
  number: number;
  planned: PlannedLane;
  suggestion: Suggestion;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

// Saved data comes from localStorage, so keep only entries with the expected shape.
function readEntries<T>(value: unknown, valid: (entry: Record<string, unknown>) => boolean) {
  const entries = new Map<number, T>();
  if (!Array.isArray(value)) {
    return entries;
  }
  for (const item of value) {
    if (Array.isArray(item) && Number.isInteger(item[0]) && isRecord(item[1]) && valid(item[1])) {
      entries.set(item[0] as number, item[1] as T);
    }
  }
  return entries;
}

function readSavedResults(repo: string): Results {
  let saved: unknown = null;
  try {
    saved = JSON.parse(localStorage.getItem(RESULTS_KEY_PREFIX + repo) ?? 'null');
  } catch {
    // Treat unreadable data as no saved results.
  }
  const record = isRecord(saved) ? saved : {};
  return {
    suggestions: readEntries<SavedSuggestion>(
      record['suggestions'],
      (entry) =>
        (isReadiness(entry['readiness']) || isPlannedLane(entry['lane'])) &&
        GATE_ACTIONS.includes(entry['gate'] as GateAction),
    ),
    steps: readEntries<FirstStep>(
      record['steps'],
      (entry) =>
        (entry['status'] === 'accepted' || entry['status'] === 'abstained') &&
        Array.isArray(entry['stages']),
    ),
    opinions: readEntries<SecondOpinion>(
      record['opinions'],
      (entry) =>
        OPINION_STATUSES.includes(entry['status'] as SecondOpinion['status']) &&
        Array.isArray(entry['members']),
    ),
  };
}

function saveResults(repo: string, results: Results): void {
  localStorage.setItem(
    RESULTS_KEY_PREFIX + repo,
    JSON.stringify({
      suggestions: [...results.suggestions],
      steps: [...results.steps],
      opinions: [...results.opinions],
    }),
  );
}

function emptyResults(): Results {
  return { suggestions: new Map(), steps: new Map(), opinions: new Map() };
}

/**
 * The issue as triage and the second opinion see it. Priority labels stay out, because the
 * lane rule applies the priority.
 */
function toTriageIssue(issue: Issue, relations: Relations | undefined) {
  return {
    number: issue.number,
    title: issue.title,
    labels: issue.tags.map((label) => label.name),
    excerpt: excerpt(issue.body, EXCERPT_LENGTH),
    relations: relations ?? { dependsOn: [], neededBy: [], related: [] },
  };
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`${API}/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await response.json().catch(() => null)) as { message?: string } | null;
  if (!response.ok) {
    throw new Error(data?.message ?? `HTTP ${response.status}`);
  }
  return data as T;
}

@Injectable({ providedIn: 'root' })
export class VerdictStore {
  private readonly issues = inject(IssueStore);

  readonly status = signal<VerdictStatus>('checking');
  readonly provider = signal<string | null>(null);
  // Ready models of the default provider. The first one is the provider's default.
  readonly models = signal<string[]>([]);
  // The model that the user picked for triage, or null for the provider's default.
  readonly chosenModel = signal<string | null>(localStorage.getItem(MODEL_KEY));
  readonly error = signal<string | null>(null);
  readonly progress = signal<{ done: number; total: number } | null>(null);
  readonly stepLoading = signal<number | null>(null);
  readonly opinionLoading = signal<number | null>(null);

  /** The provider and model that triage uses, such as "ollama · d3:4b". */
  readonly model = computed(() => {
    const model = this.chosenModel() ?? this.models()[0];
    return model ? `${this.provider()} · ${model}` : this.provider();
  });

  // Results of the last repository that changed them. They are also saved per repository,
  // so a reload or a return to another repository reads them back.
  private readonly results = signal<Results & { repo: string }>({ repo: '', ...emptyResults() });

  private readonly current = computed<Results>(() => {
    const repo = this.issues.repo();
    const results = this.results();
    return results.repo === repo ? results : readSavedResults(repo);
  });

  /** Suggestions of the loaded issues, with the lane that laneFor gives a readiness answer. */
  readonly suggestions = computed(() => {
    const issues = new Map(this.issues.issues().map((issue) => [issue.number, issue]));
    const suggestions = new Map<number, Suggestion>();
    for (const [number, saved] of this.current().suggestions) {
      const issue = issues.get(number);
      const readiness = saved.readiness ?? null;
      const lane =
        readiness === null
          ? saved.lane
          : issue && laneFor(issue.priority, this.issues.blockers(number), readiness);
      if (lane) {
        suggestions.set(number, { ...saved, readiness, lane });
      }
    }
    return suggestions;
  });
  readonly steps = computed(() => this.current().steps);
  readonly opinions = computed(() => this.current().opinions);

  /**
   * Planned issues whose suggestion points to another lane with a clear margin. The gate's
   * effort rule does not apply here: a large issue in the wrong lane is still drift.
   */
  readonly drift = computed<Drift[]>(() => {
    this.issues.plan();
    const drift: Drift[] = [];
    for (const [number, suggestion] of this.suggestions()) {
      const planned = this.issues.laneOf(number);
      if (
        planned !== 'inbox' &&
        planned !== suggestion.lane &&
        suggestion.margin !== null &&
        suggestion.margin >= MIN_MARGIN &&
        !(suggestion.lane === 'now' && this.issues.blockers(number).length > 0) &&
        this.issues.issues().some((issue) => issue.number === number)
      ) {
        drift.push({ number, planned, suggestion });
      }
    }
    return drift.sort((a, b) => (b.suggestion.margin ?? 0) - (a.suggestion.margin ?? 0));
  });

  /** Suggestions whose lane differs from the issue's current lane. */
  readonly pending = computed(() => {
    this.issues.plan();
    return [...this.suggestions()].filter(
      ([number, suggestion]) => this.issues.laneOf(number) !== suggestion.lane,
    );
  });

  /** Pending suggestions that can be accepted in bulk. See isConfident. */
  readonly confident = computed(() =>
    this.pending().filter(([number, suggestion]) =>
      isConfident(suggestion, this.issues.blockers(number)),
    ),
  );

  /** Pending suggestions that need a person: the gate sends them to review, or they are blocked. */
  readonly toReview = computed(() =>
    this.pending().filter(
      ([number, suggestion]) => !isConfident(suggestion, this.issues.blockers(number)),
    ),
  );

  readonly running = computed(() => this.progress() !== null);

  async checkStatus(): Promise<void> {
    this.status.set('checking');
    try {
      const response = await fetch(`${API}/status`);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const data = (await response.json()) as {
        default: string;
        providers: {
          id: string;
          readiness?: string;
          models?: { name: string; default: boolean; status?: string }[];
        }[];
      };
      const provider = data.providers.find((entry) => entry.id === data.default);
      const ready = (provider?.models ?? [])
        .filter((entry) => entry.status === 'ready')
        .sort((a, b) => Number(b.default) - Number(a.default))
        .map((entry) => entry.name);
      this.provider.set(provider?.id ?? null);
      this.models.set(ready);
      // A saved choice that the API no longer offers falls back to the default.
      if (!ready.includes(this.chosenModel() ?? '')) {
        this.chooseModel(null);
      }
      this.status.set(provider?.readiness === 'ready' ? 'ready' : 'offline');
      this.error.set(
        provider?.readiness === 'ready'
          ? null
          : `Provider ${data.default} is ${provider?.readiness ?? 'unknown'}.`,
      );
    } catch {
      this.status.set('offline');
      this.error.set('The Verdict API does not answer. Start it with pnpm run api.');
    }
  }

  /** Picks the model for later triage requests. Null, or the default model, means the default. */
  chooseModel(model: string | null): void {
    const chosen = model === this.models()[0] ? null : model;
    this.chosenModel.set(chosen);
    if (chosen === null) {
      localStorage.removeItem(MODEL_KEY);
    } else {
      localStorage.setItem(MODEL_KEY, chosen);
    }
  }

  /** Asks Verdict Kit for a lane and an effort for each issue, in batches. */
  async triage(issues: Issue[]): Promise<void> {
    if (issues.length === 0 || this.running()) {
      return;
    }
    const repo = this.issues.repo();
    this.error.set(null);
    this.progress.set({ done: 0, total: issues.length });
    let failed = 0;
    try {
      for (let start = 0; start < issues.length; start += BATCH_SIZE) {
        const chunk = issues.slice(start, start + BATCH_SIZE);
        const { verdicts } = await postJson<{ verdicts: TriageVerdict[] }>('triage', {
          issues: chunk.map((issue) => this.triageIssue(issue)),
          model: this.chosenModel() ?? undefined,
        });
        if (this.issues.repo() !== repo) {
          return;
        }
        this.store(repo, (results) => {
          for (const verdict of verdicts) {
            if (verdict.status !== 'ok' || !isReadiness(verdict.readiness)) {
              failed += 1;
              continue;
            }
            results.suggestions.set(verdict.number, {
              readiness: verdict.readiness,
              probabilities: verdict.probabilities ?? null,
              effort: verdict.effort ?? null,
              model: `${verdict.provider} · ${verdict.model ?? 'default'}`,
              template: verdict.template ?? null,
              margin: verdict.margin ?? null,
              // Without a gate outcome, a person decides.
              gate: verdict.gate?.action ?? 'review',
            });
          }
        });
        this.progress.set({ done: start + chunk.length, total: issues.length });
      }
      if (failed > 0) {
        this.error.set(`Verdict Kit could not triage ${failed} of ${issues.length} issues.`);
      }
    } catch (error) {
      this.error.set(`Triage failed: ${error instanceof Error ? error.message : 'unknown error'}.`);
    } finally {
      this.progress.set(null);
    }
  }

  /** Asks the engineering.task-route cascade for the first work step of one issue. */
  async firstStep(issue: Issue): Promise<void> {
    const repo = this.issues.repo();
    this.stepLoading.set(issue.number);
    this.error.set(null);
    try {
      const result = await postJson<{
        cascade: string;
        status: 'accepted' | 'abstained';
        provider: string | null;
        model: string | null;
        step: string | null;
        probabilities: Record<string, number> | null;
        stages: CascadeStage[];
      }>('first-step', {
        // The task-route cascade was calibrated on this input, so it keeps every label and
        // gets no relations.
        issue: {
          number: issue.number,
          title: issue.title,
          labels: issue.labels.map((label) => label.name),
          excerpt: excerpt(issue.body, EXCERPT_LENGTH),
        },
      });
      if (result.status === 'accepted' && result.step === null) {
        throw new Error('no step in the answer');
      }
      const step = result.step;
      this.store(repo, (results) =>
        results.steps.set(issue.number, {
          status: result.status,
          step,
          probability: step === null ? null : (result.probabilities?.[step] ?? null),
          model:
            result.provider === null ? null : `${result.provider} · ${result.model ?? 'default'}`,
          cascade: result.cascade,
          stages: result.stages,
        }),
      );
    } catch (error) {
      this.error.set(
        `First step failed: ${error instanceof Error ? error.message : 'unknown error'}.`,
      );
    } finally {
      this.stepLoading.set(null);
    }
  }

  /** Asks two local models the triage questions through the issue-atlas consensus profile. */
  async secondOpinion(issue: Issue): Promise<void> {
    const repo = this.issues.repo();
    this.opinionLoading.set(issue.number);
    this.error.set(null);
    try {
      const opinion = await postJson<SecondOpinion>('second-opinion', {
        issue: this.triageIssue(issue),
      });
      this.store(repo, (results) => results.opinions.set(issue.number, opinion));
    } catch (error) {
      this.error.set(
        `Second opinion failed: ${error instanceof Error ? error.message : 'unknown error'}.`,
      );
    } finally {
      this.opinionLoading.set(null);
    }
  }

  accept(number: number): void {
    const suggestion = this.suggestions().get(number);
    if (suggestion) {
      this.issues.setLane(number, suggestion.lane);
    }
  }

  /** Accepts every suggestion that the gate allows and leaves the rest for review. */
  acceptConfident(): void {
    for (const [number] of this.confident()) {
      this.accept(number);
    }
  }

  /** Deletes the saved suggestions, first steps and second opinions of the current repository. */
  forget(): void {
    const repo = this.issues.repo();
    localStorage.removeItem(RESULTS_KEY_PREFIX + repo);
    this.results.set({ repo, ...emptyResults() });
  }

  private triageIssue(issue: Issue) {
    return toTriageIssue(issue, this.issues.relations().get(issue.number));
  }

  private store(repo: string, change: (results: Results) => void): void {
    const base = this.results().repo === repo ? this.results() : readSavedResults(repo);
    const next = {
      repo,
      suggestions: new Map(base.suggestions),
      steps: new Map(base.steps),
      opinions: new Map(base.opinions),
    };
    change(next);
    this.results.set(next);
    saveResults(repo, next);
  }
}
