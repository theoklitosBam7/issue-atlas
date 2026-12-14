// Reads open issues through the GitHub search API. Unlike the issue list endpoint,
// search excludes pull requests and reports the total count.
export const SEARCH_PAGE_SIZE = 100;
// GitHub search returns at most 1,000 results for one query.
export const SEARCH_MAX_PAGE = 10;

export interface SearchPage {
  total: number;
  items: unknown[];
  authenticated: boolean;
}

export class GitHubError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function searchOpenIssues(
  repo: string,
  page: number,
  token: string | null,
  signal: AbortSignal,
): Promise<SearchPage> {
  const query = encodeURIComponent(`repo:${repo} is:issue is:open`);
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'issue-atlas',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token !== null) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const response = await fetch(
    `https://api.github.com/search/issues?q=${query}&sort=created&order=desc&per_page=${SEARCH_PAGE_SIZE}&page=${page}`,
    { headers, signal },
  );
  if (response.status === 422) {
    // Search answers 422 for a repository that does not exist or that the token cannot read.
    throw new GitHubError(404, 'not_found', 'repository not found or private');
  }
  if (response.status === 401) {
    throw new GitHubError(401, 'unauthenticated', 'GITHUB_TOKEN is not valid');
  }
  if (response.status === 403 || response.status === 429) {
    const advice = token === null ? ', or set GITHUB_TOKEN in .env' : '';
    throw new GitHubError(
      429,
      'rate_limited',
      `GitHub rate limit reached, try again in a minute${advice}`,
    );
  }
  if (!response.ok) {
    throw new GitHubError(502, 'github_error', `GitHub answered HTTP ${response.status}`);
  }

  const data = (await response.json()) as { total_count?: unknown; items?: unknown };
  if (typeof data.total_count !== 'number' || !Array.isArray(data.items)) {
    throw new GitHubError(502, 'github_error', 'GitHub sent an unexpected response');
  }
  return { total: data.total_count, items: data.items, authenticated: token !== null };
}
