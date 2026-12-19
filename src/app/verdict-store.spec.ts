import { TestBed } from '@angular/core/testing';
import { IssueStore } from './issue-store';
import markdownStudioIssues from './fixtures/markdown-studio-issues.json';
import { toIssue } from './models';
import { VerdictStore } from './verdict-store';

function issueWith(number: number, priority: string, body = '') {
  return toIssue({
    number,
    title: `Issue ${number}`,
    body,
    labels: [{ name: `priority:${priority}` }],
  })!;
}

describe('VerdictStore', () => {
  let issues: IssueStore;
  let verdict: VerdictStore;

  beforeEach(() => {
    localStorage.clear();
    issues = TestBed.inject(IssueStore);
    verdict = TestBed.inject(VerdictStore);
    issues.showIssues('owner/repo', [
      issueWith(1, 'high'),
      issueWith(2, 'normal'),
      issueWith(3, 'low'),
    ]);
    vi.stubGlobal('fetch', async () =>
      Response.json({
        verdicts: [
          { number: 1, status: 'ok', readiness: 'ready', margin: 0.6, gate: { action: 'allow' } },
          { number: 2, status: 'ok', readiness: 'ready', margin: 0.1, gate: { action: 'review' } },
          // An answer without a gate outcome must not count as confident.
          { number: 3, status: 'ok', readiness: 'ready', margin: 0.8 },
        ],
      }),
    );
  });

  afterEach(() => vi.unstubAllGlobals());

  it('accepts in bulk only the suggestions that the gate allows', async () => {
    await verdict.triage(issues.issues());
    expect(verdict.toReview().map(([number]) => number)).toEqual([2, 3]);

    verdict.acceptConfident();
    expect(issues.plan()).toEqual({ now: [1], next: [], later: [] });

    // A suggestion that needs review still moves when a person accepts it.
    verdict.accept(2);
    expect(issues.laneOf(2)).toBe('next');
  });

  it('suggests Later while an issue has an open blocker, and its lane follows the blocker', async () => {
    const blocked = issueWith(1, 'high', '## Depends on\n#2');
    issues.showIssues('owner/repo', [blocked, ...issues.issues().slice(1)]);
    await verdict.triage(issues.issues());
    expect(verdict.suggestions().get(1)?.lane).toBe('later');

    // #2 is no longer an open issue, so #1 is ready for the lane of its priority.
    issues.showIssues('owner/repo', [blocked, issues.issues()[2]]);
    expect(verdict.suggestions().get(1)?.lane).toBe('now');
  });

  it('reads a saved template v1 result with the lane its model chose', () => {
    localStorage.setItem(
      'issue-atlas:verdict:owner/repo',
      JSON.stringify({ suggestions: [[3, { lane: 'next', gate: 'allow', margin: 0.5 }]] }),
    );
    TestBed.resetTestingModule();
    const reloaded = TestBed.inject(VerdictStore);
    TestBed.inject(IssueStore).showIssues('owner/repo', [issueWith(3, 'low')]);
    expect(reloaded.suggestions().get(3)).toMatchObject({ lane: 'next', readiness: null });
  });
});

describe('VerdictStore partial triage', () => {
  it('replaces the suggestion of a triaged issue and keeps the others', async () => {
    localStorage.clear();
    const issues = TestBed.inject(IssueStore);
    const verdict = TestBed.inject(VerdictStore);
    const [one, two] = [1, 2].map((number) => issueWith(number, 'high'));
    issues.showIssues('owner/repo', [one, two]);
    const answers = [
      [
        { number: 1, status: 'ok', readiness: 'ready', gate: { action: 'allow' } },
        { number: 2, status: 'ok', readiness: 'ready', gate: { action: 'allow' } },
      ],
      [{ number: 2, status: 'ok', readiness: 'waits', gate: { action: 'review' } }],
    ];
    vi.stubGlobal('fetch', async () => Response.json({ verdicts: answers.shift() }));

    await verdict.triage([one, two]);
    await verdict.triage([two]);

    expect(verdict.suggestions().get(1)).toMatchObject({ lane: 'now', gate: 'allow' });
    expect(verdict.suggestions().get(2)).toMatchObject({ lane: 'later', gate: 'review' });
    vi.unstubAllGlobals();
  });
});

describe('VerdictStore saved results and drift', () => {
  const verdicts = [
    { number: 1, status: 'ok', readiness: 'ready', margin: 0.6, gate: { action: 'allow' } },
    // Clear margin but large work: the gate reviews it, yet it still counts as drift.
    { number: 2, status: 'ok', readiness: 'ready', margin: 0.5, gate: { action: 'review' } },
    // Close margin: not drift.
    { number: 3, status: 'ok', readiness: 'ready', margin: 0.1, gate: { action: 'review' } },
  ];

  function setUp() {
    const issues = TestBed.inject(IssueStore);
    const verdict = TestBed.inject(VerdictStore);
    issues.showIssues(
      'owner/repo',
      [1, 2, 3, 4].map((number) => issueWith(number, 'high')),
    );
    return { issues, verdict };
  }

  beforeEach(() => localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());

  it('keeps suggestions after a reload and forgets them on request', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ verdicts }));
    const first = setUp();
    await first.verdict.triage(first.issues.issues());

    TestBed.resetTestingModule();
    const { verdict } = setUp();
    expect([...verdict.suggestions().keys()]).toEqual([1, 2, 3]);
    expect(verdict.suggestions().get(2)).toMatchObject({ lane: 'now', gate: 'review' });

    verdict.forget();
    TestBed.resetTestingModule();
    expect(setUp().verdict.suggestions().size).toBe(0);
  });

  it('ignores saved results that do not have the expected shape', () => {
    localStorage.setItem(
      'issue-atlas:verdict:owner/repo',
      JSON.stringify({
        suggestions: [
          [1, { lane: 'someday', gate: 'allow' }],
          [2, null],
        ],
      }),
    );
    expect(setUp().verdict.suggestions().size).toBe(0);
  });

  it('lists planned issues whose clear suggestion points to another lane', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ verdicts }));
    const { issues, verdict } = setUp();
    await verdict.triage(issues.issues());
    expect(verdict.drift()).toEqual([]);

    for (const number of [1, 2, 3]) issues.setLane(number, 'later');
    expect(verdict.drift().map((entry) => entry.number)).toEqual([1, 2]);

    issues.setLane(1, 'now');
    expect(verdict.drift().map((entry) => entry.number)).toEqual([2]);
  });
});

describe('VerdictStore model picker and second opinion', () => {
  const status = (models: string[]) => ({
    default: 'ollama',
    providers: [
      {
        id: 'ollama',
        readiness: 'ready',
        models: models.map((name, index) => ({ name, default: index === 0, status: 'ready' })),
      },
    ],
  });

  function setUp(models: string[]) {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url.endsWith('/status')) return Response.json(status(models));
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      if (url.endsWith('/second-opinion')) {
        return Response.json({
          consensus: 'issue-atlas.triage.consensus@1',
          status: 'disagreed',
          readiness: null,
          effort: null,
          members: [
            { model: 'd3:4b', outcome: 'ok', readiness: 'ready', effort: 'small' },
            { model: 'strands-decider:2b', outcome: 'ok', readiness: 'waits', effort: 'small' },
          ],
        });
      }
      return Response.json({ verdicts: [{ number: 1, status: 'ok', readiness: 'ready' }] });
    });
    const issues = TestBed.inject(IssueStore);
    const verdict = TestBed.inject(VerdictStore);
    issues.showIssues('owner/repo', [toIssue({ number: 1, title: 'Issue 1' })!]);
    return { issues, verdict, bodies };
  }

  beforeEach(() => localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());

  it('sends the chosen model and drops a saved model that the API no longer offers', async () => {
    const first = setUp(['d3:4b', 'strands-decider:2b']);
    await first.verdict.checkStatus();
    await first.verdict.triage(first.issues.issues());
    expect(first.bodies[0]['model']).toBeUndefined();

    first.verdict.chooseModel('strands-decider:2b');
    await first.verdict.triage(first.issues.issues());
    expect(first.bodies[1]['model']).toBe('strands-decider:2b');
    expect(first.verdict.model()).toBe('ollama · strands-decider:2b');

    TestBed.resetTestingModule();
    const kept = setUp(['d3:4b', 'strands-decider:2b']);
    await kept.verdict.checkStatus();
    expect(kept.verdict.chosenModel()).toBe('strands-decider:2b');

    TestBed.resetTestingModule();
    const gone = setUp(['d3:4b']);
    await gone.verdict.checkStatus();
    expect(gone.verdict.chosenModel()).toBeNull();
    expect(gone.verdict.model()).toBe('ollama · d3:4b');
  });

  it('keeps a second opinion with the other saved results', async () => {
    const { issues, verdict, bodies } = setUp(['d3:4b']);
    await verdict.secondOpinion(issues.issues()[0]);
    expect(bodies[0]['issue']).toMatchObject({ number: 1, title: 'Issue 1' });

    TestBed.resetTestingModule();
    const reloaded = setUp(['d3:4b']).verdict;
    expect(reloaded.opinions().get(1)).toMatchObject({
      status: 'disagreed',
      members: [{ readiness: 'ready' }, { readiness: 'waits' }],
    });

    reloaded.forget();
    expect(reloaded.opinions().size).toBe(0);
  });
});

describe('VerdictStore lane rule', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());

  it('combines priority, blockers and readiness for the Markdown Studio issues', async () => {
    const issues = TestBed.inject(IssueStore);
    const verdict = TestBed.inject(VerdictStore);
    // All five issues have priority:high. #176 stands in for the open CodeMirror migration.
    const studio = markdownStudioIssues.map((raw) => toIssue(raw)!);
    issues.showIssues('owner/repo', [...studio, issueWith(176, 'high')]);
    const readiness: Record<number, string> = {
      193: 'ready',
      194: 'ready',
      196: 'ready',
      197: 'needs_design',
      198: 'ready',
      176: 'waits',
    };
    const bodies: { issues: { number: number; labels: string[]; relations: unknown }[] }[] = [];
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      return Response.json({
        verdicts: body.issues.map(({ number }: { number: number }) => ({
          number,
          status: 'ok',
          readiness: readiness[number],
          gate: { action: 'allow' },
        })),
      });
    });

    await verdict.triage(issues.issues());

    const lanes = Object.fromEntries(
      [...verdict.suggestions()].map(([number, suggestion]) => [number, suggestion.lane]),
    );
    expect(lanes).toEqual({
      193: 'now',
      194: 'now',
      // Blocked by open #193, although the model says ready.
      196: 'later',
      // High priority, but it needs a design first.
      197: 'next',
      // Blocked by open #176.
      198: 'later',
      176: 'later',
    });

    const sent = bodies.flatMap((body) => body.issues).find((issue) => issue.number === 196)!;
    expect(sent.labels).not.toContain('priority:high');
    expect(sent.relations).toMatchObject({ dependsOn: [{ number: 193, state: 'open' }] });
  });
});
