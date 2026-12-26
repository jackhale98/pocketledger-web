// Which repositories a signed-in person can keep a journal in: those the GitHub App
// was given that they may read, their own or shared with them.

import { RemoteAuthError, RemoteError, RemoteNotFound } from '$lib/contracts/storage';
import { GITHUB_API } from './github-rest';

export interface GitHubRepo {
  /** `owner/name`. */
  slug: string;
  name: string;
  branch: string;
  private: boolean;
  /** False: this person can look but not change anything there. */
  canWrite: boolean;
}

/** Where someone chooses the repositories the app may use. */
export const installUrl = (app: string) => `https://github.com/apps/${encodeURIComponent(app)}/installations/new`;

const PAGE = 100;
/** Enough for anyone's ledgers; whoever gave the app everything can narrow it down on GitHub. */
const MAX_PAGES = 5;

interface RepoJson {
  full_name: string;
  name: string;
  default_branch: string;
  private: boolean;
  archived?: boolean;
  pushed_at?: string | null;
  permissions?: { push?: boolean };
}

async function ask(token: string, path: string, fetcher: typeof fetch, refused: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetcher(`${GITHUB_API}${path}`, {
    cache: 'no-store',
    headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) throw new RemoteAuthError(refused);
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok && res.status !== 404) throw new RemoteError(res.status, typeof body.message === 'string' ? body.message : '', 'GitHub');
  return { status: res.status, body };
}

/**
 * Whether anyone on the internet can read a repository, as GitHub says now. Anything but a clear
 * "private" counts as public, and no answer is an error: a journal must not end up there by accident.
 */
export async function isPublic(token: string, slug: string, fetcher: typeof fetch = (...a) => fetch(...a)): Promise<boolean> {
  const { status, body } = await ask(token, `/repos/${slug.split('/').map(encodeURIComponent).join('/')}`, fetcher, 'GitHub refused the access token. It may have expired.');
  if (status === 404) throw new RemoteNotFound(slug);
  return body.private !== true;
}

export async function listRepos(token: string, fetcher: typeof fetch = (...a) => fetch(...a)): Promise<GitHubRepo[]> {
  async function all<T>(path: string, key: string): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const { status, body } = await ask(token, `${path}?per_page=${PAGE}&page=${page}`, fetcher, 'GitHub signed you out. Sign in again.');
      if (status === 404) throw new RemoteError(404, typeof body.message === 'string' ? body.message : '', 'GitHub');
      const items = (body[key] ?? []) as T[];
      out.push(...items);
      if (items.length < PAGE) break;
    }
    return out;
  }
  const installs = await all<{ id: number; suspended_at?: string | null }>('/user/installations', 'installations');
  const lists = await Promise.all(
    installs.filter((i) => !i.suspended_at).map((i) => all<RepoJson>(`/user/installations/${i.id}/repositories`, 'repositories')),
  );
  return lists
    .flat()
    .filter((r) => !r.archived)
    .sort((a, b) => (b.pushed_at ?? '').localeCompare(a.pushed_at ?? ''))
    .map((r) => ({ slug: r.full_name, name: r.name, branch: r.default_branch || 'main', private: r.private, canWrite: r.permissions?.push !== false }));
}
