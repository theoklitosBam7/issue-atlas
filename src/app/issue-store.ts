import { Injectable, computed, signal } from '@angular/core';
import {
  Issue,
  IssueLabel,
  Lane,
  PLANNED_LANES,
  PRIORITIES,
  Plan,
  PlannedLane,
  Priority,
  toIssue,
} from './models';
import { issueRelations, openBlockers } from './relations';

const PLAN_KEY_PREFIX = 'issue-atlas:plan:';
const LAST_REPO_KEY = 'issue-atlas:last-repo';
const REPO_PATTERN = /^[\w.-]+\/[\w.-]+$/;
const PAGE_SIZE = 100;
// GitHub search returns at most 1,000 results, 10 pages, for one query.
const MAX_PAGES = 10;
const MAX_LABEL_ROWS = 12;

export type LoadState = 'idle' | 'loading' | 'ready' | 'error';

export interface LabelRow {
  label: IssueLabel;
  total: number;
  counts: Record<Priority, number>;
}

interface SearchPage {
  total: number;
  items: unknown[];
  authenticated: boolean;
}

const PRIORITY_RANK: Record<Priority, number> = { high: 0, normal: 1, low: 2, none: 3 };
const LANE_FOR_PRIORITY: Record<Priority, PlannedLane> = {
  high: 'now',
  normal: 'next',
  low: 'later',
  none: 'later',
};

function emptyPlan(): Plan {
  return { now: [], next: [], later: [] };
}

function emptyCounts(): Record<Priority, number> {
  return { high: 0, normal: 0, low: 0, none: 0 };
}

function isSearchPage(data: unknown): data is SearchPage {
  const page = data as SearchPage | null;
  return typeof page?.total === 'number' && Array.isArray(page.items);
}

/** Calls GitHub search from the browser, without a token. Used when the Node API does not run. */
async function searchGitHubDirectly(repo: string, page: number): Promise<SearchPage> {
  const query = encodeURIComponent(`repo:${repo} is:issue is:open`);
  const response = await fetch(
    `https://api.github.com/search/issues?q=${query}&sort=created&order=desc&per_page=${PAGE_SIZE}&page=${page}`,
    { headers: { Accept: 'application/vnd.github+json' } },
  );
  if (response.status === 422) {
    throw new Error('repository not found or private');
  }
  if (response.status === 403 || response.status === 429) {
    throw new Error('GitHub rate limit reached, try again in a minute');
  }
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const data = (await response.json()) as { total_count?: unknown; items?: unknown };
  const result = { total: data.total_count, items: data.items, authenticated: false };
  if (!isSearchPage(result)) {
    throw new Error('unexpected response');
  }
  return result;
}

/**
 * Reads one page of open issues through the Node API, which adds GITHUB_TOKEN when it is set.
 * When the API does not answer with JSON, for example because it is not running, it asks
 * GitHub directly.
 */
async function searchOpenIssues(repo: string, page: number): Promise<SearchPage> {
  let data: unknown = null;
  try {
    const response = await fetch(
      `/api/github/issues?repo=${encodeURIComponent(repo)}&page=${page}`,
    );
    data = await response.json();
  } catch {
    return searchGitHubDirectly(repo, page);
  }
  if (isSearchPage(data)) {
    return data;
  }
  const message = (data as { message?: unknown } | null)?.message;
  throw new Error(typeof message === 'string' ? message : 'unexpected response');
}

@Injectable({ providedIn: 'root' })
export class IssueStore {
  readonly repo = signal('');
  readonly issues = signal<Issue[]>([]);
  // Open issues in the repository, including the ones not loaded yet.
  readonly total = signal(0);
  readonly authenticated = signal(false);
  readonly loadState = signal<LoadState>('idle');
  readonly loadingMore = signal(false);
  private readonly loadedPages = signal(0);
  readonly notice = signal<string | null>(null);
  readonly plan = signal<Plan>(emptyPlan());

  readonly query = signal('');
  readonly priorityFilter = signal<Priority | null>(null);
  readonly labelFilter = signal<string | null>(null);
  readonly selectedNumber = signal<number | null>(null);

  readonly hasFilters = computed(
    () =>
      this.query().trim() !== '' || this.priorityFilter() !== null || this.labelFilter() !== null,
  );

  readonly visible = computed(() => {
    const words = this.query().trim().toLowerCase().split(/\s+/).filter(Boolean);
    const priority = this.priorityFilter();
    const label = this.labelFilter();
    return this.issues().filter((issue) => {
      const text = `#${issue.number} ${issue.title} ${issue.body}`.toLowerCase();
      return (
        words.every((word) => text.includes(word)) &&
        (priority === null || issue.priority === priority) &&
        (label === null || issue.tags.some((tag) => tag.name === label))
      );
    });
  });

  readonly lanes = computed<Record<Lane, Issue[]>>(() => {
    const visible = this.visible();
    const visibleByNumber = new Map(visible.map((issue) => [issue.number, issue]));
    const plan = this.plan();
    const planned = new Set(PLANNED_LANES.flatMap((lane) => plan[lane]));
    const pick = (numbers: number[]) =>
      numbers
        .map((number) => visibleByNumber.get(number))
        .filter((issue): issue is Issue => issue !== undefined);
    const inbox = visible
      .filter((issue) => !planned.has(issue.number))
      .sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || b.number - a.number);
    return { inbox, now: pick(plan.now), next: pick(plan.next), later: pick(plan.later) };
  });

  /** Dependency and related-work references of every loaded issue. */
  readonly relations = computed(() =>
    issueRelations(this.issues(), this.issues().length >= this.total()),
  );

  readonly selectedIssue = computed(
    () => this.issues().find((issue) => issue.number === this.selectedNumber()) ?? null,
  );

  /** Priorities that at least one issue has, in rank order. */
  readonly usedPriorities = computed(() => {
    const used = new Set(this.issues().map((issue) => issue.priority));
    return PRIORITIES.filter((priority) => used.has(priority));
  });

  /** The most used labels, with their issue counts per priority. */
  readonly labelRows = computed<LabelRow[]>(() => {
    const rows = new Map<string, LabelRow>();
    for (const issue of this.issues()) {
      for (const tag of issue.tags) {
        const row = rows.get(tag.name) ?? { label: tag, total: 0, counts: emptyCounts() };
        row.total += 1;
        row.counts[issue.priority] += 1;
        rows.set(tag.name, row);
      }
    }
    return [...rows.values()]
      .sort((a, b) => b.total - a.total || a.label.name.localeCompare(b.label.name))
      .slice(0, MAX_LABEL_ROWS);
  });

  readonly labelMax = computed(() =>
    Math.max(1, ...this.labelRows().flatMap((row) => PRIORITIES.map((p) => row.counts[p]))),
  );

  readonly canLoadMore = computed(
    () => this.loadedPages() < MAX_PAGES && this.issues().length < this.total(),
  );

  readonly stats = computed(() => {
    const issues = this.issues();
    const plan = this.plan();
    const planned = PLANNED_LANES.reduce((sum, lane) => sum + plan[lane].length, 0);
    const words = issues.map((issue) => issue.words).sort((a, b) => a - b);
    return {
      open: issues.length,
      high: issues.filter((issue) => issue.priority === 'high').length,
      planned,
      plannedPercent: issues.length === 0 ? 0 : Math.round((planned / issues.length) * 100),
      medianWords: words.length === 0 ? 0 : words[Math.floor(words.length / 2)],
    };
  });

  /** Loads the repository that was open last time, if there is one. */
  restoreLastRepo(): void {
    const repo = localStorage.getItem(LAST_REPO_KEY);
    if (repo !== null && REPO_PATTERN.test(repo)) {
      void this.load(repo);
    }
  }

  async load(repo: string): Promise<void> {
    const target = repo
      .trim()
      .replace(/^(https?:\/\/)?github\.com\//, '')
      .replace(/\/+$/, '');
    if (!REPO_PATTERN.test(target)) {
      this.notice.set(`"${repo}" is not a repository. Use the form owner/name.`);
      return;
    }

    this.loadState.set('loading');
    this.notice.set(null);
    try {
      const page = await searchOpenIssues(target, 1);
      this.showIssues(
        target,
        page.items.map(toIssue).filter((issue) => issue !== null),
      );
      this.total.set(page.total);
      this.authenticated.set(page.authenticated);
      this.loadedPages.set(1);
      localStorage.setItem(LAST_REPO_KEY, target);
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown error';
      this.loadState.set(this.issues().length > 0 ? 'ready' : 'error');
      this.notice.set(`Could not load ${target}: ${reason}.`);
    }
  }

  /** Loads the next page of open issues, newest first. */
  async loadMore(): Promise<void> {
    if (!this.canLoadMore() || this.loadingMore()) {
      return;
    }
    const repo = this.repo();
    const nextPage = this.loadedPages() + 1;
    this.loadingMore.set(true);
    this.notice.set(null);
    try {
      const page = await searchOpenIssues(repo, nextPage);
      if (this.repo() !== repo) {
        return;
      }
      // New issues can shift the pages, so skip issues that are already loaded.
      const known = new Set(this.issues().map((issue) => issue.number));
      const added = page.items
        .map(toIssue)
        .filter((issue) => issue !== null && !known.has(issue.number)) as Issue[];
      this.loadedPages.set(nextPage);
      const issues = [...this.issues(), ...added];
      this.issues.set(issues);
      this.total.set(page.total);
      this.plan.set(this.readPlan(repo, issues));
      if (page.items.length === 0) {
        // Issues were closed meanwhile and the pages ran out before the old total.
        this.total.set(issues.length);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown error';
      this.notice.set(`Could not load more issues: ${reason}.`);
    } finally {
      this.loadingMore.set(false);
    }
  }

  showIssues(repo: string, issues: Issue[]): void {
    this.repo.set(repo);
    this.issues.set(issues);
    this.plan.set(this.readPlan(repo, issues));
    this.selectedNumber.set(null);
    this.clearFilters();
    this.loadState.set('ready');
  }

  laneOf(number: number): Lane {
    const plan = this.plan();
    return PLANNED_LANES.find((lane) => plan[lane].includes(number)) ?? 'inbox';
  }

  /** Moves an issue to a lane, before another issue of that lane or at its end. */
  move(number: number, lane: Lane, beforeNumber: number | null): void {
    this.plan.update((plan) => {
      const next: Plan = {
        now: plan.now.filter((n) => n !== number),
        next: plan.next.filter((n) => n !== number),
        later: plan.later.filter((n) => n !== number),
      };
      if (lane !== 'inbox') {
        const index = beforeNumber === null ? -1 : next[lane].indexOf(beforeNumber);
        if (index === -1) {
          next[lane].push(number);
        } else {
          next[lane].splice(index, 0, number);
        }
      }
      return next;
    });
    this.savePlan();
  }

  /** Open issues that this issue lists under a dependency heading. */
  blockers(number: number): number[] {
    return openBlockers(this.relations().get(number));
  }

  setLane(number: number, lane: Lane): void {
    if (this.laneOf(number) !== lane) {
      this.move(number, lane, null);
    }
  }

  /**
   * Places every issue in the inbox in the lane that its priority label suggests. An issue
   * with a confirmed blocker stays in the inbox instead of going into Now.
   */
  autoPlan(): void {
    const plan = this.plan();
    const next: Plan = { now: [...plan.now], next: [...plan.next], later: [...plan.later] };
    const planned = new Set(PLANNED_LANES.flatMap((lane) => plan[lane]));
    const inbox = this.issues()
      .filter((issue) => !planned.has(issue.number))
      .sort((a, b) => a.number - b.number);
    const skipped: string[] = [];
    for (const issue of inbox) {
      const lane = LANE_FOR_PRIORITY[issue.priority];
      const blockers = this.blockers(issue.number);
      if (lane === 'now' && blockers.length > 0) {
        skipped.push(`#${issue.number} (blocked by ${blockers.map((n) => `#${n}`).join(', ')})`);
        continue;
      }
      next[lane].push(issue.number);
    }
    this.plan.set(next);
    this.savePlan();
    if (skipped.length > 0) {
      const issues = skipped.length === 1 ? 'issue' : 'issues';
      this.notice.set(
        `Auto-plan kept ${skipped.length} blocked ${issues} out of Now: ${skipped.join(', ')}. Drag a card to plan it anyway.`,
      );
    }
  }

  resetPlan(): void {
    this.plan.set(emptyPlan());
    this.savePlan();
  }

  select(number: number | null): void {
    this.selectedNumber.set(number);
  }

  toggleLabel(label: string): void {
    this.labelFilter.update((current) => (current === label ? null : label));
  }

  focusCell(label: string, priority: Priority): void {
    const active = this.labelFilter() === label && this.priorityFilter() === priority;
    this.labelFilter.set(active ? null : label);
    this.priorityFilter.set(active ? null : priority);
  }

  clearFilters(): void {
    this.query.set('');
    this.priorityFilter.set(null);
    this.labelFilter.set(null);
  }

  /**
   * Saves the plan. Saved entries for issues that are not loaded yet stay at the end of
   * their lane, so loading more issues brings them back.
   */
  private savePlan(): void {
    const key = PLAN_KEY_PREFIX + this.repo();
    const loaded = new Set(this.issues().map((issue) => issue.number));
    const saved = this.readSavedPlan(key);
    const plan = this.plan();
    const next: Plan = {
      now: [...plan.now, ...saved.now.filter((n) => !loaded.has(n))],
      next: [...plan.next, ...saved.next.filter((n) => !loaded.has(n))],
      later: [...plan.later, ...saved.later.filter((n) => !loaded.has(n))],
    };
    localStorage.setItem(key, JSON.stringify(next));
  }

  private readSavedPlan(key: string): Plan {
    const plan = emptyPlan();
    let saved: unknown;
    try {
      saved = JSON.parse(localStorage.getItem(key) ?? 'null');
    } catch {
      return plan;
    }
    if (typeof saved !== 'object' || saved === null) {
      return plan;
    }
    const seen = new Set<number>();
    for (const lane of PLANNED_LANES) {
      const numbers: unknown = (saved as Record<string, unknown>)[lane];
      if (!Array.isArray(numbers)) {
        continue;
      }
      for (const number of numbers) {
        if (typeof number === 'number' && !seen.has(number)) {
          seen.add(number);
          plan[lane].push(number);
        }
      }
    }
    return plan;
  }

  private readPlan(repo: string, issues: Issue[]): Plan {
    const known = new Set(issues.map((issue) => issue.number));
    const saved = this.readSavedPlan(PLAN_KEY_PREFIX + repo);
    return {
      now: saved.now.filter((n) => known.has(n)),
      next: saved.next.filter((n) => known.has(n)),
      later: saved.later.filter((n) => known.has(n)),
    };
  }
}
