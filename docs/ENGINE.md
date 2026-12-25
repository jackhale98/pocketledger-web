# The engine: hledger in WebAssembly

PocketLedger never reimplements hledger. Every report, balance, budget, CSV
conversion and validation comes from **hledger itself**, compiled to
`wasm32-wasi` and run in a Web Worker.

## What ships

| | |
|---|---|
| hledger | **2.0.2** (tag `hledger-2.0.2`, commit `0e791eb6`), unmodified source |
| Toolchain | GHC 9.12 via [ghc-wasm-meta](https://gitlab.haskell.org/haskell-wasm/ghc-wasm-meta) |
| Flavours | **Reactor** (Option B, preferred): hledger's own CLI dispatch compiled as a reactor module that keeps the parsed journal in memory. **CLI** (Option A, fallback): the `hledger` executable as a WASI command module. Both come from the same build, so the two can't be different hledger versions |
| Pin | `engine/wasm.lock` (URL, sha256, size of all three files). `engine/scripts/fetch.sh` refuses a mismatching file. |
| Served as | `wasm/hledger-<sha256[0..16]>.wasm` (content-addressed, so updates are atomic) |
| Size | reactor 17.69 MiB raw · 5.80 MiB gzip · 3.83 MiB brotli; CLI 17.60 MiB raw · 5.77 MiB gzip · 3.81 MiB brotli |

`engine/scripts/build.sh` builds everything from source, with three stub
packages (`terminal-size`, `req`, `http-client`) that remove the TLS/socket C
dependency tree.

**Nothing here can reach the network or run a program.** hledger 2 has commands
that download prices by running scripts (`get`, `import --get`), and CSV rules
can run a command (`source | CMD`). In this build they fail: the HTTP client is
a stub that always throws, and WASI offers no processes or sockets. The console
also refuses such commands before they reach the engine: `consoleCommand()` in
`src/lib/engine/args.ts` runs only commands on its list of read-only ones.
`tests/unit/engine.restrictions.test.ts` tests both, and that every command
hledger lists is classified.

Prior art read and reused:

- **hledger-anywhere** — the `cabal.project` + stub packages, the minimal
  WASI environment (`HOME=/` avoids a `geteuid` call WASI doesn't support;
  `/` must be a preopen because the GHC RTS `chdir`s at start-up), and the
  pin-by-URL-and-sha256 scheme.
- **choai** (`wasm/RESULTS.md`, `Bindings.hs`) — the reactor-module layout
  for Option B (`-optl-mexec-model=reactor`, `--export=hs_init`, JSFFI glue
  from `post-link.mjs`), and its size attribution (regex-tdfa and emojis are
  the largest avoidable dependencies).

## Option B: the reactor

`engine/hledger-wasm/` builds hledger 2.0.2 (no source changes) as a
`wasm32-wasi` reactor module exporting three JSFFI functions:

- `hledgerRun(argsJson) -> {"code","stdout","stderr"}` runs hledger's own CLI
  code (`src/CliMain.hs`, a marked copy of `Hledger.Cli.main`) against an
  in-memory parse cache keyed by input files + input options;
- `hledgerInvalidate()` drops the cache (the app calls it on every mount);
- `hledgerVersion()`.

Stub packages for `req`, `http-client` and `terminal-size` were written for
this repository (so no network code is linked). `engine/scripts/build.sh`
reproduces the build (pinned ghc-wasm-meta commit, hledger commit, and a cabal
freeze file); `engine/RESULTS.md` has the full measurements and the parity
report (84/84 cases byte-identical to native, stdout, stderr and exit code).

Reactor, glue and CLI module are published together as release
`engine-v2.0.2`. `fetch.sh` puts them in `public/wasm/` and refuses any file
that doesn't match `engine/wasm.lock`. It takes a matching local build first
(`engine/artifacts/`, or `ENGINE_DIR=<dir>`), so the app can run with an engine
that isn't released yet. The worker falls back to the CLI module if the reactor
fails to start. Every golden passes on both (`ENGINE=reactor npm test`).

## How it is invoked

```
UI thread ──postMessage──▶ engine.worker.ts ──▶ HledgerEngine ──▶ EngineBackend.run(argv)
                                                (contracts/engine.ts)     │
                                                                          ▼
                                         WASI (browser_wasi_shim), in-memory fs:
                                           /            (preopen; RTS needs it)
                                           /vault/…     (the vault's files, read-only)
                                           /tmp
```

- `src/lib/engine/backend.ts` — `WasiCliBackend`: compiles the module once,
  instantiates it **per call** with `hledger -f /vault/<root> <command> … -O json`,
  captures stdout/stderr and the exit code.
- `src/lib/engine/hledger-engine.ts` — implements the `Engine` contract:
  builds argv from `QueryOpts` (`args.ts`), decodes JSON (`decode/`), and
  caches results per `(snapshot revision, argv)`. `load()` runs
  `print -O json`, which both validates the journal (parse, balancing,
  assertions) and yields the transaction list, so the first screen costs one
  parse.
- `decode/json.ts` quotes `decimalMantissa` before `JSON.parse`, so amounts
  are exact decimal strings and never pass through a float.
- Errors keep hledger's message verbatim; `decode/errors.ts` only extracts
  `file:line[:column]` and maps `/vault/x` back to `x`.

The same code runs under Node in the test suite (`tests/helpers/engine.ts`),
which is how the goldens exercise the exact browser code path.

## Measurements

Reactor (Option B), `tests/fixtures/example.hledger`, Node 22: first
`bs -O json` 660 ms (compile 46 + instantiate 35 + parse/report 578); **warm
`bs -O json` 420–540 ms**; warm `is -M -O json` 240–310 ms; peak memory 42 MiB.
The remaining cost on large journals is hledger's pretty-printed JSON encoder;
the report computation itself is ~20 ms. `engine/RESULTS.md` compares these with
hledger 1.52.4: parsing is 2–2.6× faster, warm reports about the same, and the
download 1 MiB (brotli) larger.

### Option A (CLI)

On `tests/fixtures/example.hledger` (791 transactions, 9 commodities, 624
prices), Node 22 / V8 on x86-64 (`npm run bench:engine`):

| | measured | target | hard limit |
|---|---:|---:|---:|
| Transfer (brotli / gzip) | 3.81 / 5.77 MiB | ≤ 6 MB | ≤ 10 MB |
| Compile | 54 ms | | |
| Balance sheet, each call | **750 ms** | ≤ 150 ms | ≤ 500 ms |
| Peak memory (linear) | 26 MiB | ≤ 150 MB | ≤ 300 MB |
| Golden parity (110 cases) | **100 %** | 100 % | 100 % |

With hledger 1.52.4, every report on the demo vault (≈150 transactions) took
110–270 ms.

The one miss is the warm large-journal report: Option A re-parses the journal
on every command. Mitigations in place: per-revision result caching, `load`
doubling as the transaction query, payees derived from that result, and all
views querying only what they show. Option B (a reactor module that keeps the
parsed `Journal` in memory and dispatches CLI commands against it) removes the
re-parse; its build lives in `engine/hledger-wasm/` and `engine.yml`, and it
plugs in behind the same `EngineBackend` interface. Results go in
`engine/RESULTS.md`.

## Goldens

`tests/golden/cases.json` lists fixture × command cases. `npm run golden`
(with `HLEDGER=/path/to/native/hledger` of the **same pinned version**)
regenerates `tests/golden/expected/*.out.gz`; `tests/golden/engine.test.ts`
requires the WASM output to be **byte-identical**. Regenerate them on every
engine bump.

## Updating hledger

1. Bump the version, tag and commit in `engine/scripts/build.sh`, the version
   in `engine/hledger-wasm/hledger-wasm.cabal`, the freeze file, and the names
   in `engine.yml`. Copy the new `Cli.hs` into `src/CliMain.hs` and re-apply the
   changes marked `[pocketledger]`.
2. Run `engine/scripts/build.sh`, put the three checksums and sizes in
   `engine/wasm.lock`, and run `engine/scripts/fetch.sh`.
3. With the matching native hledger: `engine/scripts/check-reactor.mjs`, then
   `npm run golden`; review JSON changes in the decoders
   (`src/lib/engine/decode/`), and new commands and flags in
   `src/lib/engine/args.ts`.
4. Run the **Build engine** workflow with the release name (`engine-vX.Y.Z`),
   or push that tag. It builds, tests and publishes the three files. Then pin
   the checksums and sizes from its run summary in `engine/wasm.lock`: CI output
   can differ from a local build by a few bytes.

## Large journals

Benchmarked with `PERF=1 ENGINE=reactor npx vitest run tests/perf` (the app's
real call sequence, `tests/perf/app.bench.test.ts`; synthetic journals from
`tests/perf/make-journal.ts`), Node 22, reactor engine with hledger 1.52.4.
hledger 2.0.2 parses and checks the 5,000-transaction journal in 0.6 s instead
of 1.7 s on the same machine:

| | 791 txns | 5,000 txns | 20,000 txns |
|---|---:|---:|---:|
| Open, before (`print -O json` of everything) | 1.6 s | 5.6 s | 23.5 s |
| Open, now (`stats` + recent window + lists) | 1.1 s | 2.2 s | 6.6 s |
| Save, before | 1.3 s | 5.7 s | 20.7 s |
| Save, now (screen updates after parse + window) | 0.9 s | 2.0 s | 5.5 s |
| Register of one account, before / now (12 months) | 0.01 / 0.01 s | 1.6 / 0.3 s | 6.8 / 1.6 s |
| Dashboard reports (each) | 0.03–1.0 s | 0.05–0.3 s | 0.2–0.5 s |

Where the time went: hledger's pretty-printed JSON. `print -O json` of 20,000
transactions is 48 MB and took 19 s, while parsing the same journal takes
4.6 s (native hledger: 1.4 s parse, 4.1 s print). So the app now:

- validates with `hledger stats` (full parse with hledger's checks, tiny output);
- loads only the most recent ~500 transactions (`src/lib/vault/window.ts`),
  fetching older ones as you scroll;
- runs searches as hledger queries over the whole journal (`expr:` per word);
- shows the last 12 months of a register (running balance carried in with
  `-H`) until asked for all;
- refreshes payees, accounts and commodities in the background after a save.

What remains is mostly hledger's parse, which runs ~3.5× slower in WebAssembly
than natively and happens on every save (the reactor's parse cache is keyed by
file content). The next lever would be compact JSON output: hledger's
`toJsonText` (hledger-lib `Hledger/Data/Json.hs`) pretty-prints with
aeson-pretty, which is 3–5× slower than `aeson.encode`. Changing it means
patching hledger itself, so it is left as a decision (see DECISIONS D-020).
