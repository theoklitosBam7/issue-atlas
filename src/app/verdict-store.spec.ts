import { TestBed } from '@angular/core/testing';
import { IssueStore } from './issue-store';
import { toIssue } from './models';
import { VerdictStore } from './verdict-store';

describe('VerdictStore', () => {
  let issues: IssueStore;
  let verdict: VerdictStore;

  beforeEach(() => {
    localStorage.clear();
    issues = TestBed.inject(IssueStore);
    verdict = TestBed.inject(VerdictStore);
    issues.showIssues(
      'owner/repo',
      [1, 2, 3].map((number) => toIssue({ number, title: `Issue ${number}`, labels: [] })!),
    );
    vi.stubGlobal('fetch', async () =>
      Response.json({
        verdicts: [
          { number: 1, status: 'ok', lane: 'now', margin: 0.6, gate: { action: 'allow' } },
          { number: 2, status: 'ok', lane: 'next', margin: 0.1, gate: { action: 'review' } },
          // An answer without a gate outcome must not count as confident.
          { number: 3, status: 'ok', lane: 'later', margin: 0.8 },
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
});

describe('VerdictStore partial triage', () => {
  it('replaces the suggestion of a triaged issue and keeps the others', async () => {
    localStorage.clear();
    const issues = TestBed.inject(IssueStore);
    const verdict = TestBed.inject(VerdictStore);
    const [one, two] = [1, 2].map((number) => toIssue({ number, title: `Issue ${number}` })!);
    issues.showIssues('owner/repo', [one, two]);
    const answers = [
      [
        { number: 1, status: 'ok', lane: 'now', gate: { action: 'allow' } },
        { number: 2, status: 'ok', lane: 'now', gate: { action: 'allow' } },
      ],
      [{ number: 2, status: 'ok', lane: 'later', gate: { action: 'review' } }],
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
    { number: 1, status: 'ok', lane: 'now', margin: 0.6, gate: { action: 'allow' } },
    // Clear margin but large work: the gate reviews it, yet it still counts as drift.
    { number: 2, status: 'ok', lane: 'now', margin: 0.5, gate: { action: 'review' } },
    // Close margin: not drift.
    { number: 3, status: 'ok', lane: 'now', margin: 0.1, gate: { action: 'review' } },
  ];

  function setUp() {
    const issues = TestBed.inject(IssueStore);
    const verdict = TestBed.inject(VerdictStore);
    issues.showIssues(
      'owner/repo',
      [1, 2, 3, 4].map((number) => toIssue({ number, title: `Issue ${number}` })!),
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
