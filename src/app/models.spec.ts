import { outline, priorityOfLabel, toIssue } from './models';

describe('priorityOfLabel', () => {
  it.each([
    ['priority:high', 'high'],
    ['Priority: Critical', 'high'],
    ['P0', 'high'],
    ['priority/P2', 'normal'],
    ['prio-medium', 'normal'],
    ['High Priority', 'high'],
    ['low-priority', 'low'],
    ['priority: 3', 'low'],
  ])('reads %s as %s', (name, expected) => {
    expect(priorityOfLabel(name)).toBe(expected);
  });

  it.each(['bug', 'high', 'p5', 'priority:someday', 'performance', 'up for grabs'])(
    'ignores %s',
    (name) => {
      expect(priorityOfLabel(name)).toBeNull();
    },
  );
});

describe('toIssue', () => {
  it('splits a Conventional Commit title and keeps non-priority labels as tags', () => {
    const issue = toIssue({
      number: 7,
      title: 'feat(editor): add tabs',
      body: 'one two three',
      labels: [{ name: 'enhancement', color: 'a2eeef' }, { name: 'P3' }, { name: 'ui' }],
    });
    expect(issue).toMatchObject({
      kind: 'feat',
      scope: 'editor',
      summary: 'add tabs',
      priority: 'low',
      words: 3,
    });
    expect(issue?.tags.map((tag) => tag.name)).toEqual(['enhancement', 'ui']);
  });

  it('uses the highest of several priority labels', () => {
    const issue = toIssue({ number: 3, title: 'x', labels: [{ name: 'P3' }, { name: 'P1' }] });
    expect(issue?.priority).toBe('high');
  });

  it('keeps a plain title and has no priority without a priority label', () => {
    const issue = toIssue({ number: 1, title: 'Crash on save', labels: [{ name: 'bug' }] });
    expect(issue).toMatchObject({
      kind: null,
      scope: null,
      summary: 'Crash on save',
      priority: 'none',
    });
  });

  it('skips pull requests and bad data', () => {
    expect(toIssue({ number: 2, title: 'x', pull_request: {} })).toBeNull();
    expect(toIssue({ title: 'no number' })).toBeNull();
  });
});

describe('outline', () => {
  it('ignores headings inside code fences and below level 3', () => {
    const body = ['# Top', '```', '## Not a heading', '```', '### Third ###', '#### Fourth'].join(
      '\n',
    );
    expect(outline(body)).toEqual([
      { level: 1, text: 'Top' },
      { level: 3, text: 'Third' },
    ]);
  });
});
