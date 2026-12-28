// The other end of a sync that goes through GitHub's API: the parts of api.github.com the app uses, on top
// of a real git repository. What ends up in it is judged by git itself. Nothing leaves the test.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface Reply {
  status: number;
  /** JSON, unless `text` is set. */
  body?: unknown;
  text?: string;
}
type Change = Record<string, string | null>;

export class GitHubRepo {
  readonly dir = mkdtempSync(join(tmpdir(), 'pl-github-'));
  readonly requests: string[] = [];
  /** Answers that never arrive: the request is carried out, then the connection drops. */
  loseAnswerTo: RegExp | null = null;
  /** Refuses to move the branch with this message. */
  protectedBy = '';
  token: string | null = null;
  private = true;

  constructor(files: Record<string, string>, readonly branch = 'main') {
    this.git(['init', '-q', '--bare', '-b', branch]);
    this.commit(files, 'Start');
  }
  close() {
    rmSync(this.dir, { recursive: true, force: true });
  }

  git(args: string[], input?: string, env: Record<string, string> = {}): string {
    const who = { GIT_AUTHOR_NAME: 'Partner', GIT_AUTHOR_EMAIL: 'partner@example.com', GIT_COMMITTER_NAME: 'Partner', GIT_COMMITTER_EMAIL: 'partner@example.com' };
    return execFileSync('git', args, { cwd: this.dir, input: input ?? '', env: { ...process.env, ...who, ...env }, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 1 << 28 }).toString();
  }
  /** Someone else commits and pushes. */
  commit(changes: Change, message: string, modes: Record<string, string> = {}): string {
    let tree: string | null = null;
    let parent: string | null = null;
    try {
      parent = this.git(['rev-parse', '--verify', '-q', `refs/heads/${this.branch}`]).trim();
      tree = this.git(['rev-parse', `${parent}^{tree}`]).trim();
    } catch {
      /* the first commit */
    }
    const id = this.git(['commit-tree', this.#tree(tree, Object.entries(changes).map(([path, content]) => ({ path, mode: modes[path] ?? '100644', content }))), ...(parent ? ['-p', parent] : []), '-m', message]).trim();
    this.git(['update-ref', `refs/heads/${this.branch}`, id]);
    return id;
  }
  text(path: string, at = this.branch): string | null {
    try {
      return this.git(['show', `${at}:${path}`]);
    } catch {
      return null;
    }
  }
  log(format = '%s'): string[] {
    return this.git(['log', '--topo-order', `--format=${format}`, this.branch]).trim().split('\n');
  }

  #tree(base: string | null, entries: { path: string; mode: string; content?: string | null; sha?: string | null }[]): string {
    const env = { GIT_INDEX_FILE: join(this.dir, 'index-api') };
    this.git(['read-tree', ...(base ? [base] : ['--empty'])], '', env);
    for (const e of entries) {
      if (e.sha === null || e.content === null) {
        // GitHub: "Returns an error if you try to delete a file that does not exist."
        if (!this.git(['ls-files', '--', e.path], '', env)) throw new Error('GitRPC::BadObjectState');
        this.git(['update-index', '--index-info'], `0 ${'0'.repeat(40)}\t${e.path}\n`, env);
      } else {
        const sha = e.sha ?? this.git(['hash-object', '-w', '--stdin'], e.content!).trim();
        this.git(['update-index', '--add', '--cacheinfo', `${e.mode},${sha},${e.path}`], '', env);
      }
    }
    return this.git(['write-tree'], '', env).trim();
  }

  #listed(from: string, to: string) {
    const out = this.git(['log', '--reverse', '--topo-order', '--format=%B%x1f%an%x1f%aI%x1f%P%x1e', `${from}..${to}`]);
    return out.split('\x1e').map((r) => r.trim().split('\x1f')).filter((r) => r.length > 1).map(([message, name, date, parents]) => ({ commit: { message: message!.trim(), author: { name, date } }, parents: parents!.trim().split(' ').map((sha) => ({ sha })) }));
  }

  handle(method: string, url: URL, body: Record<string, any> | null, headers: Record<string, string> = {}): Reply {
    this.requests.push(`${method} ${url.pathname}`);
    if (this.token && headers['authorization'] !== `Bearer ${this.token}`) return { status: 401, body: { message: 'Bad credentials' } };
    let r: Reply;
    try {
      r = this.#answer(method, url, body, headers);
    } catch (e) {
      const said = String((e as { stderr?: Buffer }).stderr ?? (e as Error).message);
      r = { status: /Not a valid|unknown revision|bad revision|does not exist|Needed a single/i.test(said) ? 404 : 422, body: { message: said.trim() || 'Not Found' } };
    }
    if (this.loseAnswerTo?.test(`${method} ${url.pathname}`)) {
      this.loseAnswerTo = null;
      throw new TypeError('Failed to fetch');
    }
    return r;
  }
  /** For `fetch` in unit tests. */
  readonly fetch = (async (input: string, init: RequestInit = {}) => {
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const r = this.handle(init.method ?? 'GET', new URL(input), init.body ? JSON.parse(String(init.body)) : null, headers);
    return new Response(r.text ?? JSON.stringify(r.body), { status: r.status });
  }) as unknown as typeof fetch;

  #answer(method: string, url: URL, body: Record<string, any> | null, _headers: Record<string, string>): Reply {
    const ok = (b: unknown, status = 200): Reply => ({ status, body: b });
    const missing: Reply = { status: 404, body: { message: 'Not Found' } };
    if (url.pathname === '/user') return ok({ id: 42, login: 'sam', name: 'Sam Example', email: null });
    const m = /^\/repos\/[^/]+\/[^/]+(?:\/(.+))?$/.exec(url.pathname);
    if (!m) return missing;
    const rest = decodeURIComponent(m[1] ?? '');
    const head = `refs/heads/${this.branch}`;
    const commitOf = (ref: string) => this.git(['rev-parse', '--verify', '-q', `${ref}^{commit}`]).trim();
    if (!rest) return ok({ full_name: 'someone/finances', private: this.private, default_branch: this.branch });

    let at = /^git\/refs?\/(heads\/.+)$/.exec(rest)?.[1];
    if (at) {
      if (`refs/${at}` !== head || !this.git(['for-each-ref', head])) return missing;
      if (method === 'GET') return ok({ ref: head, object: { type: 'commit', sha: commitOf(head) } });
      if (this.protectedBy) return { status: 422, body: { message: this.protectedBy } };
      const from = commitOf(head);
      if (!body!.force && this.git(['merge-base', from, body!.sha]).trim() !== from) return { status: 422, body: { message: 'Update is not a fast forward' } };
      this.git(['update-ref', head, body!.sha]);
      return ok({ ref: head, object: { sha: body!.sha } });
    }
    if (rest === 'git/blobs') return ok({ sha: this.git(['hash-object', '-w', '--stdin'], body!.content).trim() }, 201);
    if (rest === 'git/trees') return ok({ sha: this.#tree(this.git(['rev-parse', '--verify', `${body!.base_tree}^{tree}`]).trim(), body!.tree) }, 201);
    if (rest === 'git/commits') {
      const a = body!.author;
      const env = a ? { GIT_AUTHOR_NAME: a.name, GIT_AUTHOR_EMAIL: a.email, GIT_AUTHOR_DATE: a.date, GIT_COMMITTER_NAME: a.name, GIT_COMMITTER_EMAIL: a.email, GIT_COMMITTER_DATE: a.date } : {};
      return ok({ sha: this.git(['commit-tree', body!.tree, ...(body!.parents as string[]).flatMap((p) => ['-p', p])], body!.message, env).trim() }, 201);
    }
    at = /^git\/commits\/(\w+)$/.exec(rest)?.[1];
    if (at) return ok({ sha: at, tree: { sha: this.git(['rev-parse', `${at}^{tree}`]).trim() } });
    at = /^git\/trees\/(.+)$/.exec(rest)?.[1];
    if (at) {
      const tree = this.git(['ls-tree', '-r', '-t', '-z', at]).split('\0').filter(Boolean);
      return ok({
        truncated: false,
        tree: tree.map((l) => {
          const [, mode, type, sha, path] = /^(\d+) (\w+) (\w+)\t(.*)$/s.exec(l)!;
          return { path, mode, type, sha };
        }),
      });
    }
    at = /^git\/blobs\/(\w+)$/.exec(rest)?.[1];
    if (at) return ok({ sha: at, encoding: 'base64', content: Buffer.from(this.git(['cat-file', 'blob', at])).toString('base64') });
    const range = /^compare\/(\w+)\.\.\.(\w+)$/.exec(rest);
    if (range) {
      const count = (r: string) => Number(this.git(['rev-list', '--count', r]).trim());
      const [ahead, behind] = [count(`${range[1]}..${range[2]}`), count(`${range[2]}..${range[1]}`)];
      return ok({ status: ahead && behind ? 'diverged' : ahead ? 'ahead' : behind ? 'behind' : 'identical', ahead_by: ahead, behind_by: behind, ...(url.searchParams.get('page') === '2' ? {} : { commits: this.#listed(range[1]!, range[2]!) }) });
    }
    at = /^contents\/(.+)$/.exec(rest)?.[1];
    if (at) {
      const text = this.text(at);
      const sha = text === null ? null : this.git(['rev-parse', `${this.branch}:${at}`]).trim();
      if (method === 'GET') return text === null ? missing : ok({ type: 'file', sha, encoding: 'base64', content: Buffer.from(text).toString('base64') });
      if ((body!.sha ?? null) !== sha) return { status: 409, body: { message: `${at} does not match` } };
      this.commit({ [at]: method === 'DELETE' ? null : Buffer.from(body!.content, 'base64').toString() }, body!.message);
      return ok({ content: method === 'DELETE' ? null : { sha: this.git(['rev-parse', `${this.branch}:${at}`]).trim() } });
    }
    return missing;
  }
}
