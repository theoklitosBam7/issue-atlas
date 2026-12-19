import { FENCE_LINE, HEADING_LINE, Issue, SectionKind, headingKind } from './models';

/**
 * The board loads only open issues. So when every open issue is loaded, a referenced issue
 * that is not on the board is "closed", which also covers a pull request. Otherwise its
 * state is "unknown".
 */
export type ReferenceState = 'open' | 'closed' | 'unknown';

export interface Reference {
  number: number;
  state: ReferenceState;
}

export interface Relations {
  // References under dependency headings. The open ones are confirmed blockers.
  dependsOn: Reference[];
  // References under related-work headings. These never block.
  related: Reference[];
  // Loaded issues that list this issue under a dependency heading.
  neededBy: number[];
}

// "#12", but not "owner/repo#12" in another repository or an HTML entity such as "&#12;".
const REFERENCE = /(?<![\w/&])#(\d+)\b/g;
const SENTENCE_END = /(?<=[.!?])\s+/;
// "Coordinate with #193" asks for coordination, not for #193 to finish first.
const COORDINATION = /\bcoordinate with\b/i;

/**
 * Finds the issue numbers under dependency and related-work headings, outside code fences.
 * A subsection without a kind of its own, such as "### Order" under "## Dependencies",
 * belongs to the kind of its parent. A sentence that says "Coordinate with" counts as
 * related work, even under a dependency heading.
 */
function references(body: string): Record<SectionKind, Set<number>> {
  const found = { dependency: new Set<number>(), related: new Set<number>() };
  const headings: { level: number; kind: SectionKind | null }[] = [];
  let insideFence = false;
  for (const line of body.split('\n')) {
    if (FENCE_LINE.test(line)) {
      insideFence = !insideFence;
      continue;
    }
    if (insideFence) {
      continue;
    }
    const heading = HEADING_LINE.exec(line);
    if (heading) {
      const level = heading[1].length;
      while (headings.length > 0 && headings[headings.length - 1].level >= level) {
        headings.pop();
      }
      headings.push({ level, kind: headingKind(heading[2]) });
      continue;
    }
    let kind: SectionKind | null = null;
    for (const open of headings) {
      kind = open.kind ?? kind;
    }
    if (kind === null) {
      continue;
    }
    for (const sentence of line.split(SENTENCE_END)) {
      const sentenceKind = COORDINATION.test(sentence) ? 'related' : kind;
      for (const match of sentence.matchAll(REFERENCE)) {
        found[sentenceKind].add(Number(match[1]));
      }
    }
  }
  return found;
}

/** Reads the dependency and related-work references of every loaded issue. */
export function issueRelations(issues: Issue[], allOpenLoaded: boolean): Map<number, Relations> {
  const loaded = new Set(issues.map((issue) => issue.number));
  const reference = (number: number): Reference => ({
    number,
    state: loaded.has(number) ? 'open' : allOpenLoaded ? 'closed' : 'unknown',
  });

  const relations = new Map<number, Relations>();
  for (const issue of issues) {
    const found = references(issue.body);
    found.dependency.delete(issue.number);
    found.related.delete(issue.number);
    relations.set(issue.number, {
      dependsOn: [...found.dependency].map(reference),
      // A number under both kinds of heading counts as a dependency.
      related: [...found.related].filter((n) => !found.dependency.has(n)).map(reference),
      neededBy: [],
    });
  }
  for (const [number, relation] of relations) {
    for (const dependency of relation.dependsOn) {
      relations.get(dependency.number)?.neededBy.push(number);
    }
  }
  return relations;
}

/** The confirmed blockers: open, loaded issues under a dependency heading. */
export function openBlockers(relations: Relations | undefined): number[] {
  return (relations?.dependsOn ?? [])
    .filter((reference) => reference.state === 'open')
    .map((reference) => reference.number);
}
