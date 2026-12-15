import { Injectable, computed, inject, signal } from '@angular/core';
import { IssueStore } from './issue-store';
import { Issue, PLANNED_LANES, PlannedLane } from './models';

const API = '/api/verdict';
// Small batches let the progress bar move while the model works.
const BATCH_SIZE = 4;
const EXCERPT_LENGTH = 1500;

export type VerdictStatus = 'checking' | 'ready' | 'offline';
export type GateAction = 'allow' | 'review' | 'block';

export interface Suggestion {
  lane: PlannedLane;
  // Present only when the provider returned probabilities.
  probabilities: Record<string, number> | null;
  effort: string | null;
  model: string;
  // Template ID and version, such as "issue-atlas.triage@1".
  template: string | null;
  // Gap between the two most likely lanes, or null without probabilities.
  margin: number | null;
  // Verdict Kit gate outcome. Only "allow" suggestions are accepted in bulk.
  gate: GateAction;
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

interface TriageVerdict {
  number: number;
  status: 'ok' | 'error';
  provider?: string;
  model?: string | null;
  lane?: string | null;
  laneProbabilities?: Record<string, number> | null;
  margin?: number | null;
  effort?: string | null;
  template?: string;
  gate?: { action: GateAction };
  code?: string;
}

function isPlannedLane(value: unknown): value is PlannedLane {
  return PLANNED_LANES.includes(value as PlannedLane);
}

function toRequestIssue(issue: Issue) {
  return {
    number: issue.number,
    title: issue.title,
    labels: issue.labels.map((label) => label.name),
    excerpt: issue.body.slice(0, EXCERPT_LENGTH),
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
  readonly model = signal<string | null>(null);
  readonly error = signal<string | null>(null);
  readonly progress = signal<{ done: number; total: number } | null>(null);
  readonly stepLoading = signal<number | null>(null);

  // Suggestions belong to one repository and are dropped when another one loads.
  private readonly results = signal<{
    repo: string;
    suggestions: Map<number, Suggestion>;
    steps: Map<number, FirstStep>;
  }>({ repo: '', suggestions: new Map(), steps: new Map() });

  readonly suggestions = computed(() =>
    this.results().repo === this.issues.repo()
      ? this.results().suggestions
      : new Map<number, Suggestion>(),
  );

  readonly steps = computed(() =>
    this.results().repo === this.issues.repo()
      ? this.results().steps
      : new Map<number, FirstStep>(),
  );

  /** Suggestions whose lane differs from the issue's current lane. */
  readonly pending = computed(() => {
    this.issues.plan();
    return [...this.suggestions()].filter(
      ([number, suggestion]) => this.issues.laneOf(number) !== suggestion.lane,
    );
  });

  /** Pending suggestions that the gate allows. Only these are accepted in bulk. */
  readonly confident = computed(() =>
    this.pending().filter(([, suggestion]) => suggestion.gate === 'allow'),
  );

  /** Pending suggestions that the gate sends to review. */
  readonly toReview = computed(() =>
    this.pending().filter(([, suggestion]) => suggestion.gate !== 'allow'),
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
          models?: { name: string; default: boolean }[];
        }[];
      };
      const provider = data.providers.find((entry) => entry.id === data.default);
      const model = provider?.models?.find((entry) => entry.default)?.name ?? null;
      this.model.set(model ? `${provider?.id} · ${model}` : (provider?.id ?? null));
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
          issues: chunk.map(toRequestIssue),
        });
        if (this.issues.repo() !== repo) {
          return;
        }
        this.store(repo, (results) => {
          for (const verdict of verdicts) {
            if (verdict.status !== 'ok' || !isPlannedLane(verdict.lane)) {
              failed += 1;
              continue;
            }
            results.suggestions.set(verdict.number, {
              lane: verdict.lane,
              probabilities: verdict.laneProbabilities ?? null,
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
      }>('first-step', { issue: toRequestIssue(issue) });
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

  private store(
    repo: string,
    change: (results: {
      suggestions: Map<number, Suggestion>;
      steps: Map<number, FirstStep>;
    }) => void,
  ): void {
    this.results.update((current) => {
      const next =
        current.repo === repo
          ? { repo, suggestions: new Map(current.suggestions), steps: new Map(current.steps) }
          : {
              repo,
              suggestions: new Map<number, Suggestion>(),
              steps: new Map<number, FirstStep>(),
            };
      change(next);
      return next;
    });
  }
}
