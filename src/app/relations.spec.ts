import markdownStudioIssues from './fixtures/markdown-studio-issues.json';
import { Issue, toIssue } from './models';
import { issueRelations } from './relations';

const studio = markdownStudioIssues.map((raw) => toIssue(raw)!);

function issue(number: number, body = ''): Issue {
  return toIssue({ number, title: `Issue ${number}`, body })!;
}

describe('issueRelations', () => {
  it('reads dependencies, related work and reverse edges of the Markdown Studio issues', () => {
    const relations = issueRelations(studio, true);

    expect(relations.get(196)?.dependsOn).toEqual([{ number: 193, state: 'open' }]);
    // "Related Issues" never makes a dependency, and #187 is not an open issue.
    expect(relations.get(194)?.dependsOn).toEqual([]);
    expect(relations.get(194)?.related).toEqual([
      { number: 187, state: 'closed' },
      { number: 193, state: 'open' },
    ]);
    expect(relations.get(193)?.neededBy).toEqual([196]);
  });

  it('counts a "Coordinate with" sentence as related work, even under a dependency heading', () => {
    const relations = issueRelations(studio, true);

    // "#176 (CodeMirror decision/migration) and an ADR revision. Coordinate with #167, ..."
    expect(relations.get(198)?.dependsOn.map((reference) => reference.number)).toEqual([176]);
    expect(relations.get(198)?.related.map((reference) => reference.number)).toEqual([
      167, 173, 191, 193,
    ]);
    // "Coordinate with #193 and #196 if ..." is the only sentence with references.
    expect(relations.get(197)?.dependsOn).toEqual([]);
  });

  it('calls a reference unknown while some open issues are not loaded', () => {
    const relations = issueRelations(studio, false);
    expect(relations.get(194)?.related[0]).toEqual({ number: 187, state: 'unknown' });
    expect(relations.get(196)?.dependsOn).toEqual([{ number: 193, state: 'open' }]);
  });

  it('reads only same-repository references under real dependency and related headings', () => {
    const body = [
      '## Independent work',
      '#1 is not a dependency.',
      '## Dependencies',
      '- #2, owner/other#3, &#4; and #10, the issue itself',
      '```',
      '#5 inside a code fence',
      '```',
      '### Order',
      '#6 first',
      '## Related Issues',
      '#2 again and #7',
      '## Unrelated changes',
      '#8',
      '## Notes',
      '```md',
      '## Dependencies',
      '#9',
      '```',
    ].join('\n');

    const relations = issueRelations([issue(10, body), issue(2), issue(6)], false);

    expect(relations.get(10)?.dependsOn).toEqual([
      { number: 2, state: 'open' },
      { number: 6, state: 'open' },
    ]);
    expect(relations.get(10)?.related).toEqual([{ number: 7, state: 'unknown' }]);
    expect(relations.get(2)?.neededBy).toEqual([10]);
  });
});
