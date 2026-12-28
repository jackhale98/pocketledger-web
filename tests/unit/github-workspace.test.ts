// Commits made by hand and pushed through GitHub's API, against a real git repository.
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import type { VaultRecord } from '$lib/contracts/storage';
import { GitHubRestProvider } from '$lib/git/github-rest';
import { blobId, GitHubWorkspace } from '$lib/git/github-workspace';
import { VaultSyncEngine } from '$lib/sync/engine';
import { localTexts, saveLocal } from '$lib/sync/local';
import { MemoryVaultStore } from '$lib/store/memory';
import { belongsTo } from '$lib/vault';
import { GitHubRepo } from '../helpers/github-git';
import { vaultRecord } from './helpers/sync-fakes';

const T = (date: string, what: string, n: number) => `${date} ${what}\n    expenses:misc  ${n}\n    assets:bank\n`;
const START = { 'main.journal': `include 2026.journal\ninclude prices.db\n`, '2026.journal': `${T('2026-01-01', 'one', 1)}\n${T('2026-01-02', 'two', 2)}\n${T('2026-01-03', 'three', 3)}`, 'prices.db': 'P 2026-01-01 A 1\n', 'README.md': '# mine\n', 'tool.sh': 'echo hi\n' };

let repo: GitHubRepo;
afterEach(() => repo?.close());
let clock = Date.parse('2026-02-03T04:05:06Z');

async function device(files: Record<string, string> = START, validate?: (f: Record<string, string>) => Promise<{ path: string; message: string }[]>, on?: GitHubRepo) {
  repo = on ?? new GitHubRepo(files);
  const store = new MemoryVaultStore();
  const vault: VaultRecord = vaultRecord('v1', { provider: 'github', remote: { kind: 'github', url: 'https://github.com/someone/finances.git', branch: 'main', proxy: '', author: { name: '', email: '' }, transport: 'api' } });
  await store.putVault(vault);
  const api = GitHubRestProvider.fromRemote(vault.remote as never, () => 'secret', repo.fetch);
  const open = () => new GitHubWorkspace({ store, vaultId: 'v1', branch: 'main', api, belongs: belongsTo(vault), validate, now: () => (clock += 1000) });
  await new VaultSyncEngine({ store }).sync(vault, api);
  const ws = open();
  await expect(ws.aheadBehind()).rejects.toThrow('missing');
  expect(await ws.begin()).toBe(true);
  repo.requests.length = 0;
  return {
    store, ws, open, vault, api,
    texts: () => localTexts(store, 'v1'),
    edit: (path: string, change: string | null | ((t: string) => string)) =>
      localTexts(store, 'v1').then((t) => saveLocal(store, 'v1', [{ path, text: typeof change === 'function' ? change(t[path]!) : change }])),
    all: async () => ws.commit((await ws.status()).map((c) => c.path), 'Everything'),
  };
}

describe('commit and push', () => {
  it('names a file as git does', async () => {
    for (const t of ['', 'a\n', 'Café €\r\n'])
      expect(await blobId(t)).toBe(execFileSync('git', ['hash-object', '--stdin'], { input: t }).toString().trim());
  });

  it('several commits arrive as they were made, and nothing before the push', async () => {
    const d = await device();
    const before = repo.log('%H');
    await d.edit('2026.journal', (t) => t.replace('two', 'TWO'));
    await d.edit('2027.journal', T('2027-01-01', 'new', 9));
    expect(await d.ws.status()).toEqual([{ path: '2026.journal', status: 'modified' }, { path: '2027.journal', status: 'added' }]);
    expect((await d.ws.diff('2026.journal')).before).toBe(START['2026.journal']);
    expect(await d.ws.diff('2027.journal')).toEqual({ before: null, after: T('2027-01-01', 'new', 9) });
    await d.ws.commit(['2026.journal'], 'Shout two\n\nIt matters.');
    expect(await d.ws.status()).toEqual([{ path: '2027.journal', status: 'added' }]);
    await d.ws.commit(['2027.journal'], 'Start 2027');
    await d.edit('prices.db', null);
    await d.edit('main.journal', 'include 2026.journal\n');
    await d.all();
    expect(await d.ws.status()).toEqual([]);
    expect(await d.ws.aheadBehind()).toEqual({ ahead: 3, behind: 0 });
    expect(repo.requests).toEqual([]);
    expect(repo.log('%H')).toEqual(before);

    expect(await d.ws.push()).toEqual({ ok: true });
    expect(repo.log()).toEqual(['Everything', 'Start 2027', 'Shout two', 'Start']);
    expect(repo.log('%an <%ae>|%cn')[0]).toBe('Sam Example <42+sam@users.noreply.github.com>|Sam Example');
    expect(repo.git(['log', '-1', '--format=%aI', 'main~2'])).toMatch(/^2026-02-03T04:0/);
    expect(repo.git(['show', '--name-status', '--format=', 'main']).trim().split('\n')).toEqual(['M\tmain.journal', 'D\tprices.db']);
    expect(repo.git(['show', '--name-status', '--format=', 'main~2']).trim()).toBe('M\t2026.journal');
    expect(repo.text('README.md')).toBe('# mine\n');
    expect(repo.text('2026.journal')).toBe((await d.texts())['2026.journal']);
    expect(await d.ws.aheadBehind()).toEqual({ ahead: 0, behind: 0 });
    repo.git(['fsck', '--strict']);
    // What was pushed is the new starting point.
    expect(await d.ws.fetch().then(() => d.ws.aheadBehind())).toEqual({ ahead: 0, behind: 0 });
    await d.edit('2027.journal', null);
    await d.all();
    expect(await d.ws.push()).toEqual({ ok: true });
    expect(repo.text('2027.journal')).toBeNull();
  });

  it('keeps an executable one, an empty file empty and a long one whole', async () => {
    const d = await device({ 'main.journal': 'include run.db\n' });
    repo.commit({ 'run.db': 'P 2026-01-01 A 1\n' }, 'program', { 'run.db': '100755' });
    await d.ws.fetch();
    expect((await d.ws.pull()).updated).toEqual(['run.db']);
    const long = T('2026-01-01', 'long', 1).repeat(25_000);
    await d.edit('run.db', 'P 2026-01-02 A 2\n');
    await d.edit('empty.journal', '');
    await d.edit('long.journal', long);
    await d.all();
    expect(await d.ws.push()).toEqual({ ok: true });
    expect(repo.git(['ls-tree', 'main', 'run.db'])).toMatch(/^100755 /);
    expect(repo.text('empty.journal')).toBe('');
    expect(repo.text('long.journal')).toBe(long);
  });

  it('an edit made while its file is being committed is the next change', async () => {
    const d = await device();
    await d.edit('2026.journal', (t) => t.replace('one', 'ONE'));
    const { updateFiles } = d.store;
    d.store.updateFiles = async (...a) => {
      d.store.updateFiles = updateFiles;
      await d.edit('2026.journal', (t) => t.replace('three', 'THREE'));
      return d.store.updateFiles(...a);
    };
    await d.ws.commit(['2026.journal'], 'One');
    expect(await d.ws.status()).toEqual([{ path: '2026.journal', status: 'modified' }]);
    await d.ws.push();
    expect(repo.text('2026.journal')).toContain('ONE');
    expect(repo.text('2026.journal')).not.toContain('THREE');
  });

  it('a push whose answer is lost is recognised, not made twice', async () => {
    const d = await device();
    await d.edit('2026.journal', (t) => t.replace('one', 'ONE'));
    await d.all();
    repo.loseAnswerTo = /^PATCH/;
    await expect(d.ws.push()).rejects.toThrow('Failed to fetch');
    await d.edit('2026.journal', (t) => t.replace('three', 'THREE'));
    await d.ws.commit(['2026.journal'], 'Later');
    repo.commit({ 'README.md': 'x' }, 'Partner on top');
    // After a restart as well.
    const ws = d.open();
    expect(await ws.fetch().then(() => ws.aheadBehind())).toEqual({ ahead: 1, behind: 1 });
    await ws.pull();
    expect(await ws.push()).toEqual({ ok: true });
    expect(repo.log()).toEqual(['Merge origin/main', 'Partner on top', 'Later', 'Everything', 'Start'].sort((a, b) => repo.log().indexOf(a) - repo.log().indexOf(b)));
    expect(repo.log().filter((m) => m === 'Everything')).toHaveLength(1);
    expect(repo.text('2026.journal')).toContain('THREE');
  });

  it('a push that never got there is made again', async () => {
    const d = await device();
    await d.edit('2026.journal', (t) => t.replace('one', 'ONE'));
    await d.all();
    const { handle } = repo;
    repo.handle = function (m, ...a) {
      if (m === 'PATCH') throw new TypeError('Failed to fetch');
      return handle.call(repo, m, ...a);
    };
    await expect(d.ws.push()).rejects.toThrow('Failed to fetch');
    repo.handle = handle;
    expect(await d.ws.fetch().then(() => d.ws.aheadBehind())).toEqual({ ahead: 1, behind: 0 });
    expect(await d.ws.push()).toEqual({ ok: true });
    expect(repo.log()).toEqual(['Everything', 'Start']);
  });

  it('says why GitHub refuses, and never forces', async () => {
    const d = await device();
    await d.edit('2026.journal', (t) => t.replace('one', 'ONE'));
    await d.all();
    repo.protectedBy = 'Changes must be made through a pull request.';
    expect(await d.ws.push()).toEqual({ ok: false, message: 'GitHub did not take the push: Changes must be made through a pull request.' });
    repo.protectedBy = '';
    repo.commit({ 'README.md': 'new' }, 'Partner');
    expect(await d.ws.push()).toEqual({ ok: false, message: 'GitHub has newer commits. Pull first, then push.' });
    expect(await d.ws.aheadBehind()).toEqual({ ahead: 1, behind: 1 });
    expect(await d.ws.push()).toEqual({ ok: false, message: 'GitHub has newer commits. Pull first, then push.' });
    expect(repo.log()).toEqual(['Partner', 'Start']);
  });
});

describe('push, when things get in the way', () => {
  /** Runs `then` right before the branch would move. */
  const beforeMoving = (then: () => void | Promise<void>) => {
    const { fetch } = repo;
    return ((async (url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') await then();
      return fetch(url, init);
    }) as typeof globalThis.fetch);
  };

  it('carries on where a rate limit stopped it', async () => {
    const d = await device();
    for (const n of [1, 2, 3]) {
      await d.edit('2026.journal', (t) => `${t}\n${T('2026-01-04', `n${n}`, n)}`);
      await d.ws.commit(['2026.journal'], `Commit ${n}`);
    }
    const { handle } = repo;
    let left = 2;
    repo.handle = (m, url, ...a) => (url.pathname.endsWith('/git/commits') && left-- <= 0 ? { status: 403, body: { message: 'You have exceeded a secondary rate limit.' } } : handle.call(repo, m, url, ...a));
    await expect(d.ws.push()).rejects.toMatchObject({ name: 'RemoteError', message: expect.stringContaining('secondary rate limit') });
    repo.handle = handle;
    repo.requests.length = 0;
    expect(await d.ws.push()).toEqual({ ok: true });
    expect(repo.requests.filter((r) => r === 'POST /repos/someone/finances/git/commits')).toHaveLength(1);
    expect(repo.log()).toEqual(['Commit 3', 'Commit 2', 'Commit 1', 'Start']);
  });

  it('someone else is a moment earlier', async () => {
    const d = await device();
    await d.edit('2026.journal', (t) => t.replace('one', 'ONE'));
    await d.all();
    const api = GitHubRestProvider.fromRemote(d.vault.remote as never, () => 'secret', beforeMoving(() => void repo.commit({ 'README.md': 'new' }, 'Partner')));
    const ws = new GitHubWorkspace({ store: d.store, vaultId: 'v1', branch: 'main', api, belongs: belongsTo(d.vault) });
    expect(await ws.push()).toEqual({ ok: false, message: 'GitHub has newer commits. Pull first, then push.' });
    expect(await ws.aheadBehind()).toEqual({ ahead: 1, behind: 1 });
    expect(repo.log()).toEqual(['Partner', 'Start']);
  });

  it('a commit made during the push waits for the next, also when a refresh sees the push first', async () => {
    const d = await device();
    await d.edit('2026.journal', (t) => t.replace('one', 'ONE'));
    await d.all();
    const { fetch } = repo;
    let once = true;
    const api = GitHubRestProvider.fromRemote(d.vault.remote as never, () => 'secret', (async (url: string, init?: RequestInit) => {
      const res = await fetch(url, init);
      if (init?.method === 'PATCH' && once) {
        once = false;
        await d.edit('prices.db', 'P 2026-01-01 A 5\n');
        await d.all();
        await d.ws.fetch();
      }
      return res;
    }) as typeof globalThis.fetch);
    const ws = new GitHubWorkspace({ store: d.store, vaultId: 'v1', branch: 'main', api, belongs: belongsTo(d.vault) });
    expect(await ws.push()).toEqual({ ok: true });
    expect(await ws.aheadBehind()).toEqual({ ahead: 1, behind: 0 });
    expect(await ws.push()).toEqual({ ok: true });
    expect(repo.text('prices.db')).toBe('P 2026-01-01 A 5\n');
    expect(repo.text('2026.journal')).toContain('ONE');
    expect(repo.log()).toEqual(['Everything', 'Everything', 'Start']);
  });
});

describe('pull', () => {
  it('moves on when nothing was committed here, leaving uncommitted work in other files alone', async () => {
    const d = await device();
    await d.edit('main.journal', (t) => `; mine\n${t}`);
    repo.commit({ '2026.journal': START['2026.journal'].replace('two', 'TWO'), 'extra.journal': 'x', 'README.md': 'y' }, 'Partner 1');
    repo.commit({ 'prices.db': 'P 2026-01-01 A 2\n' }, 'Partner 2');
    expect(await d.ws.fetch().then(() => d.ws.aheadBehind())).toEqual({ ahead: 0, behind: 2 });
    expect((await d.texts())['2026.journal']).toBe(START['2026.journal']);
    expect(await d.ws.pull()).toMatchObject({ updated: ['2026.journal', 'extra.journal', 'prices.db'], conflicts: [] });
    expect(await d.ws.aheadBehind()).toEqual({ ahead: 0, behind: 0 });
    expect(await d.ws.status()).toEqual([{ path: 'main.journal', status: 'modified' }]);
    expect((await d.texts())['main.journal']).toMatch(/^; mine/);
    expect((await d.texts())['README.md']).toBeUndefined();
  });

  it('refuses to touch a file with uncommitted edits', async () => {
    const d = await device();
    await d.edit('2026.journal', (t) => t.replace('one', 'ONE'));
    repo.commit({ '2026.journal': START['2026.journal'].replace('two', 'TWO') }, 'Partner');
    await d.ws.fetch();
    await expect(d.ws.pull()).rejects.toThrow('Commit your changes to 2026.journal before pulling.');
    expect((await d.texts())['2026.journal']).toContain('ONE');
    expect(await d.ws.aheadBehind()).toEqual({ ahead: 0, behind: 1 });
  });

  it('joins commits from both sides with a merge that keeps everything', async () => {
    const d = await device();
    await d.edit('2026.journal', (t) => t.replace('one', 'ONE'));
    await d.edit('mine.journal', 'mine');
    await d.edit('prices.db', null);
    await d.all();
    const theirs = repo.commit({ '2026.journal': START['2026.journal'].replace('three', 'THREE'), 'theirs.journal': 'theirs', 'README.md': 'partner', 'tool.sh': null }, 'Partner');
    await d.ws.fetch();
    expect(await d.ws.pull()).toMatchObject({ updated: ['2026.journal', 'theirs.journal'], conflicts: [], invalid: [] });
    expect(await d.ws.aheadBehind()).toEqual({ ahead: 2, behind: 0 });
    expect(await d.ws.status()).toEqual([]);
    // Another round before the push, and then one more commit.
    repo.commit({ '2026.journal': START['2026.journal'].replace('three', 'THREE').replace('two', 'TWO') }, 'Partner again');
    await d.ws.fetch();
    await d.ws.pull();
    await d.edit('mine.journal', 'mine, more');
    await d.ws.commit(['mine.journal'], 'Last');
    expect(await d.ws.push()).toEqual({ ok: true });

    const t = repo.text('2026.journal')!;
    expect(t).toBe((await d.texts())['2026.journal']);
    for (const w of ['ONE', 'TWO', 'THREE']) expect(t).toContain(w);
    expect([repo.text('mine.journal'), repo.text('theirs.journal'), repo.text('README.md'), repo.text('tool.sh'), repo.text('prices.db')]).toEqual(['mine, more', 'theirs', 'partner', null, null]);
    expect(repo.git(['log', '--merges', '--format=%s', 'main']).trim().split('\n')).toEqual(['Merge origin/main', 'Merge origin/main']);
    expect(repo.git(['rev-list', '--parents', '-n1', 'main~2']).trim().split(' ')[2]).toBe(theirs);
    repo.git(['fsck', '--strict']);
    expect(await d.ws.fetch().then(() => d.ws.aheadBehind())).toEqual({ ahead: 0, behind: 0 });
    // The files as this device now believes them to be are the ones git has.
    const s = await d.store.getSetting<{ base: { files: Record<string, string>; tree: string } }>('git:v1');
    expect(s!.base.files).toEqual(Object.fromEntries(repo.git(['ls-tree', '-r', 'main']).trim().split('\n').map((l) => [l.split('\t')[1], l.split(/\s/)[2]])));
    expect(s!.base.tree).toBe(repo.git(['rev-parse', 'main^{tree}']).trim());
  });

  it('the same line on both sides is asked about, and nothing changes until it is settled', async () => {
    const d = await device();
    await d.edit('2026.journal', (t) => t.replace('two', 'mine'));
    await d.all();
    repo.commit({ '2026.journal': START['2026.journal'].replace('two', 'theirs') }, 'Partner');
    await d.ws.fetch();
    const r = await d.ws.pull();
    expect(r.updated).toEqual([]);
    expect(r.conflicts).toMatchObject([{ path: '2026.journal', base: START['2026.journal'] }]);
    expect(r.conflicts[0]!.merged).toContain('<<<<<<<');
    expect(await d.ws.aheadBehind()).toEqual({ ahead: 1, behind: 1 });
    expect((await d.texts())['2026.journal']).toContain('mine');
    const both = START['2026.journal'].replace('two', 'mine and theirs');
    const settled = new Map([['2026.journal', { conflict: r.conflicts[0]!, text: both }]]);
    // The partner changes the same entry once more: what was chosen knows nothing of that.
    repo.commit({ '2026.journal': START['2026.journal'].replace('two', 'theirs, corrected') }, 'Partner');
    await d.ws.fetch();
    const again = await d.ws.pull(settled);
    expect(again.conflicts[0]!.remote).toContain('corrected');
    expect((await d.texts())['2026.journal']).toContain('mine');
    expect(await d.ws.pull(new Map([['2026.journal', { conflict: again.conflicts[0]!, text: both }]]))).toMatchObject({ updated: ['2026.journal'], conflicts: [] });
    expect(await d.ws.push()).toEqual({ ok: true });
    expect(repo.text('2026.journal')).toBe(both);
  });

  it('an edit outlives a deletion, whichever side made it, and a removed file can be brought back', async () => {
    const d = await device({ ...START, 'a.journal': 'a', 'b.journal': 'b', 'c.journal': 'c' });
    await d.edit('a.journal', 'a edited');
    await d.edit('b.journal', null);
    await d.all();
    repo.commit({ 'a.journal': null, 'b.journal': 'b edited', 'c.journal': null }, 'Partner');
    await d.ws.fetch();
    expect((await d.ws.pull()).updated).toEqual(['b.journal', 'c.journal']);
    expect(await d.texts()).toMatchObject({ 'a.journal': 'a edited', 'b.journal': 'b edited' });
    expect(await d.store.getSetting('removed:v1')).toMatchObject([{ path: 'c.journal', text: 'c' }]);
    expect(await d.ws.push()).toEqual({ ok: true });
    expect([repo.text('a.journal'), repo.text('b.journal'), repo.text('c.journal')]).toEqual(['a edited', 'b edited', null]);
  });

  it('holds a push back while the merged journal has an error', async () => {
    let bad = false;
    const d = await device(START, async () => (bad ? [{ path: '2026.journal', message: 'unbalanced' }] : []));
    await d.edit('2026.journal', (t) => t.replace('one', 'ONE'));
    await d.all();
    repo.commit({ 'prices.db': 'P 2026-01-01 A 3\n' }, 'Partner');
    await d.ws.fetch();
    bad = true;
    expect((await d.ws.pull()).invalid).toEqual([{ path: '2026.journal', message: 'unbalanced' }]);
    expect(await d.ws.push()).toMatchObject({ ok: false, message: expect.stringContaining('unbalanced') });
    bad = false;
    expect(await d.ws.push()).toEqual({ ok: true });
  });

  it('files an include line names later come along, and ones deleted here stay away', async () => {
    const d = await device({ 'main.journal': 'include a.journal\n', 'a.journal': 'a', 'old.txt': X() });
    await d.edit('a.journal', null);
    await d.edit('main.journal', 'include old.txt\n');
    await d.all();
    expect(await d.ws.adopt()).toEqual(['old.txt']);
    expect(await d.ws.status()).toEqual([]);
    repo.commit({ 'README.md': 'r' }, 'Partner');
    await d.ws.fetch();
    await d.ws.pull();
    expect(Object.keys(await d.texts()).sort()).toEqual(['main.journal', 'old.txt']);
  });

  it('a file committed here and then let go of is not deleted there', async () => {
    const d = await device({ 'main.journal': 'include old.txt\n', 'old.txt': X() });
    await d.edit('old.txt', (t) => t.replace('old', 'OLD'));
    await d.edit('main.journal', '; nothing\n');
    await d.all();
    await d.store.updateFiles('v1', () => new Map([['old.txt', null]]));
    repo.commit({ 'README.md': 'r' }, 'Partner');
    await d.ws.fetch();
    await d.ws.pull();
    expect(await d.ws.push()).toEqual({ ok: true });
    expect(repo.text('old.txt')).toBe(X().replace('old', 'OLD'));
  });

  it('survives being cut short between the files and the commits', async () => {
    const d = await device();
    await d.edit('2026.journal', (t) => t.replace('one', 'ONE'));
    await d.all();
    repo.commit({ '2026.journal': START['2026.journal'].replace('three', 'THREE') }, 'Partner');
    await d.ws.fetch();
    const { setSetting } = d.store;
    d.store.setSetting = async () => { throw new Error('closed'); };
    await expect(d.ws.pull()).rejects.toThrow('closed');
    d.store.setSetting = setSetting;
    const ws = d.open();
    expect(await ws.pull()).toMatchObject({ conflicts: [] });
    expect(await ws.push()).toEqual({ ok: true });
    expect(repo.text('2026.journal')).toBe(START['2026.journal'].replace('one', 'ONE').replace('three', 'THREE'));
  });

  it('follows a branch whose history was rewritten', async () => {
    const d = await device();
    const first = repo.git(['rev-parse', 'main']).trim();
    repo.commit({ '2026.journal': 'gone soon' }, 'Mistake');
    await d.ws.fetch();
    await d.ws.pull();
    repo.git(['update-ref', 'refs/heads/main', first]);
    repo.commit({ '2026.journal': START['2026.journal'].replace('two', 'TWO') }, 'Instead');
    expect(await d.ws.fetch().then(() => d.ws.aheadBehind())).toEqual({ ahead: 0, behind: 1 });
    await d.ws.pull();
    expect((await d.texts())['2026.journal']).toContain('TWO');
    expect(await d.ws.aheadBehind()).toEqual({ ahead: 0, behind: 0 });
  });

  it('a branch that is gone changes nothing here', async () => {
    const d = await device();
    repo.git(['update-ref', '-d', 'refs/heads/main']);
    await expect(d.ws.fetch()).rejects.toMatchObject({ name: 'RemoteGone' });
    expect(Object.keys(await d.texts())).toHaveLength(3);
  });
});

describe('what changed', () => {
  it('each commit not pushed yet, also after a merge, a restart, and offline', async () => {
    const d = await device();
    const one = START['2026.journal'].replace('one', 'ONE');
    await d.edit('2026.journal', one);
    await d.edit('new.journal', 'n');
    await d.ws.commit(['2026.journal', 'new.journal'], 'First');
    await d.edit('2026.journal', one.replace('two', 'TWO'));
    await d.edit('prices.db', null);
    await d.ws.commit(['2026.journal', 'prices.db'], 'Second');
    repo.requests.length = 0;
    const first = { message: 'First', files: [{ path: '2026.journal', before: START['2026.journal'], after: one }, { path: 'new.journal', before: null, after: 'n' }] };
    const second = { message: 'Second', files: [{ path: '2026.journal', before: one, after: one.replace('two', 'TWO') }, { path: 'prices.db', before: START['prices.db'], after: null }] };
    expect(await d.open().commits()).toMatchObject([second, first]);
    expect(repo.requests).toEqual([]);

    repo.commit({ '2026.journal': START['2026.journal'].replace('three', 'THREE'), 'main.journal': 'include 2026.journal\n' }, 'Partner');
    await d.ws.fetch();
    await d.ws.pull();
    const merged = (await d.texts())['2026.journal']!;
    await d.edit('2026.journal', `${merged}\n; third`);
    await d.edit('main.journal', 'include 2026.journal\n; mine\n');
    await d.all();
    expect(await d.ws.commits()).toMatchObject([
      { message: 'Everything', files: [{ path: '2026.journal', before: merged }, { path: 'main.journal', before: 'include 2026.journal\n', after: 'include 2026.journal\n; mine\n' }] },
      { message: 'Merge origin/main', merge: true, files: [] },
      second,
      first,
    ]);
    expect(await d.ws.push()).toEqual({ ok: true });
    expect(await d.ws.commits()).toEqual([]);
  });

  it('what a pull would bring, without bringing it', async () => {
    const d = await device();
    expect(await d.ws.incoming()).toEqual({ at: await d.ws.newest(), commits: [], files: [] });
    const mine = START['2026.journal'].replace('one', 'ONE');
    await d.edit('2026.journal', mine);
    await d.all();
    const theirs = START['2026.journal'].replace('three', 'THREE');
    repo.commit({ '2026.journal': theirs, 'README.md': 'new' }, 'Three\n\nAt last.');
    repo.commit({ 'b.journal': 'b', 'prices.db': null }, 'Prices are gone');
    await d.ws.fetch();
    repo.requests.length = 0;
    const r = await d.ws.incoming();
    expect(r.at).toBe(await d.ws.newest());
    expect(r.files).toEqual([
      { path: '2026.journal', before: START['2026.journal'], after: theirs },
      { path: 'b.journal', before: null, after: 'b' },
      { path: 'prices.db', before: START['prices.db'], after: null },
    ]);
    expect(r.commits).toMatchObject([{ message: 'Prices are gone', by: 'Partner', merge: false }, { message: 'Three\n\nAt last.', by: 'Partner' }]);
    expect(r.commits[0]!.at).toBeGreaterThan(Date.parse('2026-01-01'));
    // Prices were here already: only what is new was downloaded.
    expect(repo.requests.filter((p) => p.includes('/blobs/'))).toHaveLength(3);
    expect((await d.texts())['2026.journal']).toBe(mine);
    expect(await d.ws.aheadBehind()).toEqual({ ahead: 1, behind: 2 });
  });
});

describe('to and from Automatic', () => {
  it('begins only when everything is in step', async () => {
    const d = await device();
    await d.store.setSetting('git:v1', undefined);
    await d.edit('2026.journal', (t) => t.replace('one', 'ONE'));
    expect(await d.open().begin()).toBe(false);
    await new VaultSyncEngine({ store: d.store }).sync(d.vault, d.api);
    repo.commit({ 'new.journal': 'n' }, 'Partner');
    expect(await d.open().begin()).toBe(false);
    await new VaultSyncEngine({ store: d.store }).sync(d.vault, d.api);
    expect(await d.open().begin()).toBe(true);
  });
  it('Automatic carries on from what was pushed by hand, and uploads the rest', async () => {
    const d = await device();
    await d.edit('2026.journal', (t) => t.replace('one', 'ONE'));
    await d.all();
    await d.ws.push();
    await d.edit('2026.journal', (t) => t.replace('two', 'TWO'));
    await d.store.setSetting('git:v1', undefined);
    const r = await new VaultSyncEngine({ store: d.store }).sync(d.vault, d.api);
    expect(r).toMatchObject({ pushed: ['2026.journal'], pulled: [], conflicts: [] });
    expect(repo.text('2026.journal')).toContain('TWO');
  });
  it('if this browser lost the commits, Automatic asks where the files differ', async () => {
    const d = await device();
    await d.edit('2026.journal', (t) => t.replace('one', 'ONE'));
    await d.all();
    await d.store.setSetting('git:v1', undefined);
    expect(await d.open().kept()).toBe(false);
    repo.commit({ '2026.journal': START['2026.journal'].replace('three', 'THREE') }, 'Partner');
    const engine = new VaultSyncEngine({ store: d.store });
    await engine.reupload('v1');
    const r = await engine.sync(d.vault, d.api);
    expect(r.conflicts).toMatchObject([{ path: '2026.journal', local: expect.stringContaining('ONE'), remote: expect.stringContaining('THREE') }]);
    expect(r).toMatchObject({ pulled: [], pushed: [], deleted: [] });
  });
  it('a link in the repository is refused rather than overwritten', async () => {
    repo = new GitHubRepo({ '2026.journal': 'x' });
    repo.commit({ 'main.journal': '2026.journal' }, 'link', { 'main.journal': '120000' });
    await expect(device({}, undefined, repo)).rejects.toThrow('main.journal is a link to another file');
  });
});

function X() {
  return T('2025-01-01', 'old', 5);
}
