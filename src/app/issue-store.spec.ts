import { TestBed } from '@angular/core/testing';
import { IssueStore } from './issue-store';
import { Issue, toIssue } from './models';

function issue(number: number, priority: string | null): Issue {
  return toIssue({
    number,
    title: `Issue ${number}`,
    labels: priority ? [{ name: `priority:${priority}` }] : [],
  })!;
}

describe('IssueStore', () => {
  let store: IssueStore;

  beforeEach(() => {
    localStorage.clear();
    store = TestBed.inject(IssueStore);
    store.showIssues('owner/repo', [
      issue(1, 'low'),
      issue(2, 'high'),
      issue(3, 'normal'),
      issue(4, 'high'),
      issue(5, null),
    ]);
  });

  it('auto-plans the inbox by priority in issue order, with unset priority in Later', () => {
    store.autoPlan();
    expect(store.plan()).toEqual({ now: [2, 4], next: [3], later: [1, 5] });
  });

  it('keeps an issue with an open blocker out of Now and explains why', () => {
    const blocked = toIssue({
      number: 6,
      title: 'Issue 6',
      body: '## Dependencies\n#2 and #9',
      labels: [{ name: 'priority:high' }],
    })!;
    store.showIssues('owner/repo', [...store.issues(), blocked]);

    store.autoPlan();

    expect(store.plan()).toEqual({ now: [2, 4], next: [3], later: [1, 5] });
    expect(store.laneOf(6)).toBe('inbox');
    expect(store.notice()).toContain('#6 (blocked by #2)');

    // A manual move still works.
    store.setLane(6, 'now');
    expect(store.laneOf(6)).toBe('now');
  });

  it('moves an issue before another issue and back to the inbox', () => {
    store.move(1, 'now', null);
    store.move(2, 'now', null);
    store.move(3, 'now', 1);
    expect(store.plan().now).toEqual([3, 1, 2]);

    store.move(1, 'inbox', null);
    expect(store.plan().now).toEqual([3, 2]);
    expect(store.laneOf(1)).toBe('inbox');
  });

  it('restores a saved plan without unknown or duplicate issues', () => {
    localStorage.setItem(
      'issue-atlas:plan:owner/repo',
      JSON.stringify({ now: [4, 99], next: [4, 3], later: 'bad' }),
    );
    store.showIssues('owner/repo', store.issues());
    expect(store.plan()).toEqual({ now: [4], next: [3], later: [] });
  });
});

describe('IssueStore loading', () => {
  let store: IssueStore;
  let calls: string[];

  function raw(number: number) {
    return { number, title: `Issue ${number}`, labels: [] };
  }

  function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status });
  }

  // Answers each request with the first route whose key the URL contains.
  function serve(routes: Record<string, () => Response | Promise<Response>>): void {
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      const key = Object.keys(routes).find((part) => url.includes(part));
      if (key === undefined) {
        throw new Error(`unexpected request ${url}`);
      }
      return routes[key]();
    });
  }

  beforeEach(() => {
    localStorage.clear();
    calls = [];
    store = TestBed.inject(IssueStore);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('loads through the API and appends the next page without duplicates', async () => {
    serve({
      'page=1': () => json({ total: 3, items: [raw(9), raw(8)], authenticated: true }),
      // Issue 8 moved to page 2 because a new issue was opened in between.
      'page=2': () => json({ total: 3, items: [raw(8), raw(7)], authenticated: true }),
    });

    await store.load('https://github.com/owner/repo');
    expect(calls[0]).toBe('/api/github/issues?repo=owner%2Frepo&page=1');
    expect(store.authenticated()).toBe(true);
    expect(store.canLoadMore()).toBe(true);

    await store.loadMore();
    expect(store.issues().map((issue) => issue.number)).toEqual([9, 8, 7]);
    expect(store.canLoadMore()).toBe(false);
  });

  it('asks GitHub directly when the API is not running', async () => {
    serve({
      '/api/github/issues': () => new Response('Bad Gateway', { status: 504 }),
      'api.github.com/search/issues': () => json({ total_count: 1, items: [raw(5)] }),
    });

    await store.load('owner/repo');
    expect(calls[1]).toContain('q=repo%3Aowner%2Frepo%20is%3Aissue%20is%3Aopen');
    expect(store.issues().map((issue) => issue.number)).toEqual([5]);
    expect(store.authenticated()).toBe(false);
  });

  it('reports an API error without asking GitHub directly', async () => {
    serve({
      '/api/github/issues': () =>
        json({ error: 'not_found', message: 'repository not found or private' }, 404),
    });

    await store.load('owner/missing');
    expect(calls).toHaveLength(1);
    expect(store.loadState()).toBe('error');
    expect(store.notice()).toBe('Could not load owner/missing: repository not found or private.');
  });

  it('keeps planned issues that are not loaded yet', async () => {
    localStorage.setItem('issue-atlas:plan:owner/repo', JSON.stringify({ now: [7, 9] }));
    serve({
      'page=1': () => json({ total: 2, items: [raw(9)], authenticated: false }),
      'page=2': () => json({ total: 2, items: [raw(7)], authenticated: false }),
    });

    await store.load('owner/repo');
    store.move(9, 'later', null);
    await store.loadMore();
    expect(store.plan()).toEqual({ now: [7], next: [], later: [9] });
  });
});
