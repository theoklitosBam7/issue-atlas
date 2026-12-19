import markdownStudioIssues from './fixtures/markdown-studio-issues.json';
import { excerpt, outline, priorityOfLabel, toIssue } from './models';

describe('excerpt', () => {
  // The planning signal of each issue: its dependency or related-work section, with its label.
  const signals: Record<number, string[]> = {
    193: ['## Related Issues\n#167 (optional recent-document ranking)'],
    194: ['## Related Issues\nCoordinate with #187', 'Reuse authorized document opening from #193'],
    196: ['## Dependencies\n#193 (fuzzy document navigation and reusable file discovery)'],
    197: ['## Dependencies and Decisions\nRevise ADR 0002', 'Coordinate with #193 and #196'],
    198: ['## Dependencies\n#176 (CodeMirror decision/migration)', '#193 (Quick Open)'],
  };

  it.each(markdownStudioIssues)(
    'keeps the planning signal of Markdown Studio #$number',
    (issue) => {
      expect(issue.body.length).toBeGreaterThan(1500);
      const result = excerpt(issue.body, 1500);
      expect(result.length).toBeLessThanOrEqual(1500);
      expect(result.startsWith(issue.body.slice(0, 500))).toBe(true);
      for (const signal of signals[issue.number]) {
        expect(result).toContain(signal);
      }
    },
  );

  it('keeps a body that fits unchanged', () => {
    const body = '## Dependencies\n#4\n\n' + 'x'.repeat(180);
    expect(excerpt(body, body.length)).toBe(body);
  });

  it('ignores headings inside code fences', () => {
    const body = 'x'.repeat(300) + '\n```md\n## Dependencies\n#9\n```\n' + 'y'.repeat(100);
    expect(excerpt(body, 200)).toBe(body.slice(0, 200));
  });

  it('fills the reserved room with dependencies first, then related work', () => {
    const related = '## Related work\n' + 'r'.repeat(150);
    const dependencies = '## Dependencies\n#5 ' + 'd'.repeat(50) + '\n### Order\n#6 first';
    const body = [
      'Intro ' + 'i'.repeat(400),
      related,
      dependencies,
      '## Notes\n' + 'n'.repeat(100),
    ].join('\n\n');

    const result = excerpt(body, 300);

    expect(result.length).toBeLessThanOrEqual(300);
    expect(result).toContain(dependencies);
    expect(result).toContain('## Related work\nrrr');
    expect(result).not.toContain('r'.repeat(150));
    expect(result).not.toContain('## Notes');
    expect(result.indexOf('## Related work')).toBeLessThan(result.indexOf('## Dependencies'));
    expect(result.startsWith('Intro iii')).toBe(true);
  });
});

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
