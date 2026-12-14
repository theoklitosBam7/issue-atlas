export type Priority = 'high' | 'normal' | 'low' | 'none';
export type Lane = 'inbox' | 'now' | 'next' | 'later';
export type PlannedLane = Exclude<Lane, 'inbox'>;
export type Plan = Record<PlannedLane, number[]>;

export const PRIORITIES: readonly Priority[] = ['high', 'normal', 'low', 'none'];
export const PLANNED_LANES: readonly PlannedLane[] = ['now', 'next', 'later'];

export const PRIORITY_NAMES: Record<Priority, string> = {
  high: 'high',
  normal: 'normal',
  low: 'low',
  none: 'unset',
};

export interface LaneDetails {
  id: Lane;
  title: string;
  hint: string;
}

export const LANE_DETAILS: readonly LaneDetails[] = [
  { id: 'inbox', title: 'Inbox', hint: 'Not planned yet' },
  { id: 'now', title: 'Now', hint: 'This cycle' },
  { id: 'next', title: 'Next', hint: 'Queued up' },
  { id: 'later', title: 'Later', hint: 'Parked for now' },
];

export interface IssueLabel {
  name: string;
  color: string;
  description: string;
}

export interface Issue {
  number: number;
  title: string;
  // Prefix and scope of a Conventional Commit style title, such as "feat(editor): ...".
  kind: string | null;
  scope: string | null;
  summary: string;
  body: string;
  url: string;
  author: string;
  createdAt: string;
  comments: number;
  labels: IssueLabel[];
  priority: Priority;
  // Labels other than the priority label.
  tags: IssueLabel[];
  words: number;
  minutes: number;
}

export interface OutlineEntry {
  level: number;
  text: string;
}

const TITLE_PATTERN = /^([A-Za-z]+)(?:\(([^)]+)\))?!?:\s*(.+)$/;
const WORDS_PER_MINUTE = 200;

// Common priority label styles: "priority:high", "Priority: P1", "prio/low", "P0", "critical".
const PRIORITY_PREFIX = /^(?:priority|prio)\s*[:/_ -]\s*(.+)$/i;
const PRIORITY_SUFFIX = /^(.+?)[\s_-]+priority$/i;
const PRIORITY_WORDS: Record<string, Exclude<Priority, 'none'>> = {
  critical: 'high',
  urgent: 'high',
  blocker: 'high',
  highest: 'high',
  high: 'high',
  p0: 'high',
  p1: 'high',
  '0': 'high',
  '1': 'high',
  medium: 'normal',
  normal: 'normal',
  moderate: 'normal',
  p2: 'normal',
  '2': 'normal',
  low: 'low',
  lowest: 'low',
  minor: 'low',
  trivial: 'low',
  p3: 'low',
  p4: 'low',
  '3': 'low',
  '4': 'low',
};
// Bare words that mean a priority only on their own, not as part of another label.
const BARE_PRIORITY_LABELS = new Set([
  'critical',
  'urgent',
  'blocker',
  'p0',
  'p1',
  'p2',
  'p3',
  'p4',
]);

/** Returns the priority that a label name expresses, or null for other labels. */
export function priorityOfLabel(name: string): Exclude<Priority, 'none'> | null {
  const trimmed = name.trim().toLowerCase();
  const value =
    PRIORITY_PREFIX.exec(trimmed)?.[1] ??
    PRIORITY_SUFFIX.exec(trimmed)?.[1] ??
    (BARE_PRIORITY_LABELS.has(trimmed) ? trimmed : null);
  return value === null ? null : (PRIORITY_WORDS[value.trim()] ?? null);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readString(record: Record<string, unknown>, key: string, fallback = ''): string {
  const value = record[key];
  return typeof value === 'string' ? value : fallback;
}

function toLabel(raw: unknown): IssueLabel[] {
  if (!isRecord(raw) || typeof raw['name'] !== 'string') {
    return [];
  }
  return [
    {
      name: raw['name'],
      color: readString(raw, 'color', '8b8374'),
      description: readString(raw, 'description'),
    },
  ];
}

const PRIORITY_RANK: Record<Priority, number> = { high: 0, normal: 1, low: 2, none: 3 };

/** Converts one GitHub REST issue into an Issue. Returns null for pull requests and bad data. */
export function toIssue(raw: unknown): Issue | null {
  if (!isRecord(raw) || 'pull_request' in raw) {
    return null;
  }
  const number = raw['number'];
  const title = raw['title'];
  if (typeof number !== 'number' || typeof title !== 'string') {
    return null;
  }

  const labels = Array.isArray(raw['labels']) ? raw['labels'].flatMap(toLabel) : [];
  const body = readString(raw, 'body');
  const user = raw['user'];
  const titleParts = TITLE_PATTERN.exec(title);
  const words = body.split(/\s+/).filter(Boolean).length;

  // With several priority labels, the highest one wins.
  let priority: Priority = 'none';
  const tags: IssueLabel[] = [];
  for (const label of labels) {
    const labelPriority = priorityOfLabel(label.name);
    if (labelPriority === null) {
      tags.push(label);
    } else if (PRIORITY_RANK[labelPriority] < PRIORITY_RANK[priority]) {
      priority = labelPriority;
    }
  }

  return {
    number,
    title,
    kind: titleParts ? titleParts[1].toLowerCase() : null,
    scope: titleParts?.[2] ?? null,
    summary: titleParts ? titleParts[3] : title,
    body,
    url: readString(raw, 'html_url'),
    author: isRecord(user) ? readString(user, 'login', 'unknown') : 'unknown',
    createdAt: readString(raw, 'created_at'),
    comments: typeof raw['comments'] === 'number' ? raw['comments'] : 0,
    labels,
    priority,
    tags,
    words,
    minutes: Math.max(1, Math.round(words / WORDS_PER_MINUTE)),
  };
}

/** Lists the level 1 to 3 Markdown headings of a body, in document order, outside code fences. */
export function outline(body: string): OutlineEntry[] {
  const entries: OutlineEntry[] = [];
  let insideFence = false;
  for (const line of body.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      insideFence = !insideFence;
      continue;
    }
    const heading = insideFence ? null : /^(#{1,3})\s+(.+?)\s*#*$/.exec(line);
    if (heading) {
      entries.push({ level: heading[1].length, text: heading[2] });
    }
  }
  return entries;
}
