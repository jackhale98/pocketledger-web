# Setting up GitHub (and other git hosts)

PocketLedger can keep a journal in a git repository in three ways. The person
chooses *Automatic* or *By hand*; the address decides the rest
(`GitRemote.transport`):

| | **Automatic** (`'rest'`) | **By hand** on github.com (`'api'`) | **By hand** elsewhere (`'git'`) |
| --- | --- | --- | --- |
| How | GitHub's API | GitHub's API | real git (isomorphic-git) in the browser |
| Needs a proxy | **No** | **No** | **Yes**, git hosts are closed to web pages; use the worker |
| Hosts | github.com | github.com | GitLab, Bitbucket, Codeberg, your own |
| Workflow | like Dropbox; each changed file is a commit | you commit, pull and push | you commit, pull and push |

All of them authenticate with a **personal access token** (PAT). With
["Sign in with GitHub"](#sign-in-with-github) set up, a repository on GitHub
needs no token made by hand.

## Personal access token

Create a **fine-grained** token at
<https://github.com/settings/personal-access-tokens/new>:

* **Resource owner**: you (or the organisation that owns the repository).
* **Repository access**: *Only select repositories* → your ledger repository.
* **Repository permissions**: **Contents: Read and write**. (Metadata:
  Read-only is added automatically.) Nothing else.
* Expiration: your choice; when GitHub starts refusing it, the Sync page asks
  for a new one.

A classic token with the `repo` scope also works but grants access to all
your repositories — prefer fine-grained.

**The address.** Any address of the repository works: copied from the browser
(`https://github.com/you/finances`, also from a page inside it), as git writes it
(`git@github.com:you/finances.git`), or just `you/finances`.

**Files with other endings.** hledger reads any text file as a journal. If nothing in the
repository ends in `.journal`, `.hledger` or `.ledger`, PocketLedger asks which file is the
main one, say `finances.txt`. The files it includes come along whatever they are called.

**Private, please.** Before connecting, PocketLedger asks GitHub whether the repository is
public. If it is, it says so and fetches nothing until you have made it private or said
to use it all the same. On other hosts it can't check, and asks you.

**Sharing a journal.** Invite the other person to the repository (Settings →
Collaborators). With "Sign in with GitHub" they accept the invitation, sign in and
choose the repository. With tokens, each of you connects with your own. GitHub does not
offer fine-grained tokens for a repository that belongs to someone else's
personal account, so the invited person needs a *classic* token with the `repo`
scope, or the repository has to belong to an organisation you are both in.

Other hosts: GitLab — a personal/project access token with
`read_repository` and `write_repository`; Bitbucket — a repository access
token with read/write; Codeberg/Gitea — an access token with repository
read/write.

The token is stored only in this browser (IndexedDB `secrets` store, key
`vault:<vaultId>:github-token`), never in the vault record, never exported,
and sent only to GitHub, or for another host through the proxy (the worker
streams it through and does not log it).

## Automatic

Nothing to deploy: enter the address, the branch and the token. Limits:
github.com only; repositories with more than ~100 000 files are refused
(`truncated` tree); each sync that uploads N files makes N commits (messages like
`Update 2026.journal (PocketLedger)`).

## By hand on GitHub

The same token, and nothing to deploy. Changes stay on the device. The **Sync** page
(the branch icon at the top on a phone, first under *Reports* on a wide screen) lists the
changed files and has **Commit**, **Pull** and **Push**. Its number says what is waiting:

* **Commit** records all changed files with your message. It works offline.
* **Pull** brings in what others pushed. If you have commits that are not pushed, a
  merge commit joins the two. A file you changed and did not commit is never
  touched: commit first. If the same lines changed on both sides, you choose.
* **Push** makes your commits on GitHub, with their messages and times, and moves the
  branch. It never forces. If GitHub has newer commits, pull first.

Open a file to see what changed in it: before you commit, in each commit you have not
pushed, and in what others pushed, before you pull it (**See what is new**, which downloads
the changed files but does not touch yours). **Show changes** opens all of them, and is
remembered on this device.

Commits carry the name on your GitHub account and the private address GitHub gives
everyone (`…@users.noreply.github.com`). They are not signed. A branch that takes changes
only through pull requests refuses the push and says so.

A journal that is connected already can change over: **Sync → Commit by hand
instead**, and back once everything is pushed. When you start a *new* journal in an
empty place, its first file is uploaded at once.

## By hand on other hosts: the CORS proxy

isomorphic-git sends git's smart-HTTP requests to
`<proxy>/<host>/<owner>/<repo>.git/...`. The app fills in the site's own proxy, set
when it is built with `PUBLIC_GIT_PROXY`. Without one there is no default: the form
refuses to connect until you enter the address of your own, which the site's content
security policy must allow too (`PUBLIC_CSP_CONNECT_EXTRA`).

```sh
PUBLIC_GIT_PROXY=https://pocketledger-proxy.<you>.workers.dev npm run build
```

A proxy sees your token and repository contents in transit. Use one you
trust — ideally your own.

### Self-hosting the worker

The worker in [`worker/`](../worker/README.md) is ~200 lines, stateless,
with logging disabled. It forwards only the three git smart-HTTP endpoints,
only to allow-listed hosts (github.com, gitlab.com, bitbucket.org,
codeberg.org + `EXTRA_GIT_HOSTS`), only for origins in `ALLOWED_ORIGINS`.

```sh
cd worker
npm install
# set ALLOWED_ORIGINS in wrangler.toml to your site, e.g. https://ledger.example.org
npx wrangler login
npx wrangler deploy
```

Self-hosted git server (Gitea, GitLab CE…): add its host name to
`EXTRA_GIT_HOSTS` (it must be reachable over HTTPS).

## "Sign in with GitHub"

With a **GitHub App**, people sign in on github.com and choose there which
repositories PocketLedger may use, instead of making a token by hand. It suits
sharing too: the owner of a repository gives the app access to it once, and
anyone they invited to that repository only has to sign in. Without the
settings below, the app asks for a personal access token as before.

GitHub hands out tokens only to someone who knows the app's *client secret*,
which a website can't keep. The worker in `worker/` holds it: the browser sends
it the sign-in code and gets the token back. Journals never pass through it;
they go straight between the browser and `api.github.com`.

**1. Create the app.** Open this address, with your site in place of
`https://you.github.io/pocketledger-web/` (it appears four times), check the
form and press *Create GitHub App*:

```
https://github.com/settings/apps/new?name=PocketLedger-you&url=https://you.github.io/pocketledger-web/&callback_urls[]=https://you.github.io/pocketledger-web/auth/callback/&setup_url=https://you.github.io/pocketledger-web/auth/callback/&setup_on_update=true&public=true&webhook_active=false&contents=write
```

or fill it in under Settings → Developer settings → GitHub Apps → New:

| Field | Value |
| --- | --- |
| GitHub App name | anything not taken yet; people see it when they sign in |
| Homepage URL | your site |
| Callback URL | `https://<your site>/auth/callback/` |
| Expire user authorization tokens | on |
| Request user authorization (OAuth) during installation | off |
| Enable Device Flow | off |
| Setup URL | `https://<your site>/auth/callback/`, with *Redirect on update* on |
| Webhook, Active | off |
| Repository permissions | **Contents: Read and write**. Nothing else (Metadata: Read-only is added) |
| Where can it be installed | *Any account*, so that others can use it with their repositories |

Then *Generate a new client secret* and keep the page open.

**2. Deploy the worker** with your site in `ALLOWED_ORIGINS` (only the origin,
`https://you.github.io`; see above) and give it the app's credentials. They are
secrets: type them where these commands ask, nowhere else.

```sh
cd worker
npx wrangler secret put GITHUB_CLIENT_ID
npx wrangler secret put GITHUB_CLIENT_SECRET
```

**3. Tell the site.** On GitHub, in the repository the site is built from:
Settings → Secrets and variables → Actions → **Variables**:

| Variable | Value |
| --- | --- |
| `PUBLIC_GITHUB_CLIENT_ID` | the app's client ID (`Iv…`; not secret) |
| `PUBLIC_GITHUB_APP` | the app's name as in its address, `github.com/apps/<this>` |
| `PUBLIC_GIT_PROXY` | the worker's address |

and run the *Deploy to GitHub Pages* workflow again.

**How the tokens behave.** A token lasts eight hours. The app renews it through
the worker with a refresh token that works once and lasts six months, so someone
who opens the app now and then stays signed in. Both are kept only in that
browser, with the journal, and are deleted with it. If GitHub stops accepting
them, edits wait on the device and the Sync page offers to sign in again. To
withdraw access: GitHub → Settings → Applications.

An app can use only what it was given *and* the person signed in may use, so an
invited person never sees more than their invitation covers.

## Build-time variables (summary)

| Variable | Used for | Default |
| --- | --- | --- |
| `PUBLIC_DROPBOX_APP_KEY` | Dropbox sign-in | unset → no Dropbox |
| `PUBLIC_GIT_PROXY` | CORS proxy for other git hosts, and GitHub sign-in worker | unset → no proxy, no sign-in |
| `PUBLIC_GITHUB_CLIENT_ID` | "Sign in with GitHub" (needs `PUBLIC_GIT_PROXY` too) | unset → PAT only |
| `PUBLIC_GITHUB_APP` | where people choose the app's repositories | unset → no link to that page |
