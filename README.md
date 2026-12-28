# PocketLedger Web

A mobile-first, offline-capable web app for [hledger](https://hledger.org)
journals. It runs **the real hledger, compiled to WebAssembly**, entirely in
your browser — no server, no account, no analytics — and syncs with Dropbox,
GitHub, or a folder on disk.

**Try it:** <https://jackhale98.github.io/pocketledger-web/> (opens with demo data)

## What it does

- **Home** — net worth, what is left to spend this month, where it went and the
  newest entries.
- **Adding an entry** — how much, who, what for, paid with: the categories and accounts
  you use most are one tap, the rest are in a searchable list, and the journal text it
  will write is shown before you add it. All of hledger's fields are one tap further.
- **Transactions** — by day, with search (plain text or raw hledger queries like
  `acct:food amt:>20`), date and status filters, add / edit / duplicate /
  delete with account & payee autocomplete, a live balance check and the
  inferred amount for a blank posting; edit any transaction as text with live
  hledger validation; undo. Prices for shares and foreign money, notes, codes
  and links to receipts have their own place in the form.
- **Accounts** — the account tree with type filters and "Value in" (`-X`);
  tap through to a running-balance register.
- **Reports** — net worth, income and spending, tables by account, payee or
  tag, investments with cost, value and gains, forecast and prices.
- **Statements** — balance sheet, income statement, cash flow, by calendar or
  tax year and interval, printable and as CSV.
- **Budget** — `~ monthly` and `~ yearly` rules against what was spent, month by
  month or for the year, optionally carrying over what is left.
- **Business and personal** — look at one part of a journal on its own, in every
  list and report. Split it by any tag you use (`entity: acme`), by accounts, or
  by hledger queries of your own.
- **Your existing files** — open a folder as it is: included files are found
  whatever they are called, only the lines you change are touched, and the same
  files keep working with hledger on the command line.
- **Bank connection** (optional) — new entries from banks and cards in the US and Canada
  through [SimpleFIN](docs/setup-bank.md), matched with what you typed.
- **CSV import** — from any bank's file: the columns are worked out for you,
  each entry gets its category in the preview, or several with an amount each,
  and repeats are recognised. Your own `.csv.rules` work as they are; hledger
  does the converting.
- **Suggestions** — new entries are compared with the ones in your journal: "Dining,
  as 9 times before". Learned on your device from your own entries, sent nowhere,
  and nothing is filled in on import until you say so. The categories you choose can
  become hledger CSV rules, which you see before they are saved.
- **Clear and reconcile** — tick entries off in an account's own list, or work
  through a statement: it says what is left to find, points at the entries that
  would make it match, keeps your place, and records the balance once nothing is
  outstanding.
- **Close a year** — with hledger's own closing entries; statements of a closed
  year stay readable.
- **Files, Check, Console** — view and edit journal files, run hledger's
  strict checks, and run read-only hledger commands.

## Files are sacred

Every change is a minimal line-span patch against your original text, so
comments, alignment, includes, CRLF/BOM and syntax PocketLedger doesn't model
all survive. Before anything is saved, the patched journal is re-parsed by
hledger; if it no longer parses, balances or passes its assertions, the save
is refused and you see hledger's own error. See [docs/WRITER.md](docs/WRITER.md).

## hledger 2

The app runs hledger 2.0.2. It reads nearly every hledger 1 journal as before, but
is stricter about a few things:

- a sale with a cost basis (`-5 X {$5}`) whose purchase wasn't recorded the same way;
- account names with an empty part (`a::b`);
- numbers that contradict a `decimal-mark` directive.

The app shows hledger's message and the line, and changes nothing. For the first
one, `--ignore-lots` in an `hledger.conf` next to the journal brings back the old
reading. To have realised gains worked out, add a `lots:` tag to a commodity:
`commodity 1.000 VTI  ; lots:`. The full list is under D-033 in
[docs/DECISIONS.md](docs/DECISIONS.md).

## Development

```sh
npm ci
npm run fetch:engine     # downloads the pinned hledger.wasm, verifies sha256
npm run dev              # http://localhost:4321/pocketledger-web/app/
npm test                 # unit, writer fidelity, engine goldens (wasm == native)
npm run build && npm run test:e2e
```

Layout and contracts: [docs/ENGINE.md](docs/ENGINE.md), [docs/WRITER.md](docs/WRITER.md),
[docs/SYNC.md](docs/SYNC.md), [docs/DECISIONS.md](docs/DECISIONS.md).

Deploys to GitHub Pages from `main` (`.github/workflows/pages.yml`). Set
repository variables to offer Dropbox (`PUBLIC_DROPBOX_APP_KEY`, see
[docs/setup-cloud-storage.md](docs/setup-cloud-storage.md)) and "Sign in with GitHub"
(`PUBLIC_GITHUB_CLIENT_ID`, `PUBLIC_GITHUB_APP`, `PUBLIC_GIT_PROXY`, see
[docs/setup-git-providers.md](docs/setup-git-providers.md#sign-in-with-github)). Without
them GitHub works with a pasted token. The browser tests need `npm run build:test`.

## Licence

PocketLedger is free software: **GPL-3.0-or-later** (see [LICENSE](LICENSE)),
because it bundles hledger (GPL-3.0-or-later, © Simon Michael and
contributors). Third-party notices: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
The optional Cloudflare Worker in `worker/` is a separate program under
Apache-2.0. PocketLedger is not affiliated with the hledger project.
