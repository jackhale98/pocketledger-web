#!/usr/bin/env bash
# Build hledger 2.0.2 for wasm32-wasi: the reactor module the app runs (engine
# Option B) and the plain hledger executable it falls back to (Option A), both
# from the same sources so the app never mixes two hledger versions.
#
#   bash engine/scripts/build.sh
#
# Steps, each skipped when already done:
#   1. toolchain  ghc-wasm-meta at a pinned commit, FLAVOUR=9.12, into
#                 $GHC_WASM_PREFIX (default ~/.ghc-wasm). Multi-GB download.
#   2. sources    hledger at tag hledger-2.0.2 (commit checked) into
#                 engine/artifacts/vendor/hledger. Never modified.
#   3. build      wasm32-wasi-cabal build hledger-reactor hledger-cli
#                 (engine/hledger-wasm); the first build compiles ~110 Hackage
#                 packages (30-90 min).
#   4. glue       post-link.mjs generates the JSFFI glue from the linked reactor.
#   5. optimise   wasm-opt -Oz, then size (raw/gzip/brotli) and sha256.
#
# Outputs (git-ignored):
#   engine/artifacts/hledger-reactor.wasm        optimised reactor
#   engine/artifacts/hledger-reactor.jsffi.mjs   JSFFI glue for its exports
#   engine/artifacts/hledger.wasm                optimised hledger executable
#   engine/artifacts/*.unopt.wasm                linked modules before wasm-opt
# Set ENGINE_OUT=/some/dir to also copy the three shipped files there.
#
# Prior art: lc-at/hledger-anywhere scripts/build-hledger-wasm.sh (toolchain,
# pinned tag, network stubs) and choai/wasm scripts/build.sh (reactor link
# flags, post-link before wasm-opt).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
engine="$(cd "$here/.." && pwd)"
project="$engine/hledger-wasm"
artifacts="$engine/artifacts"

GHC_WASM_PREFIX="${GHC_WASM_PREFIX:-$HOME/.ghc-wasm}"
GHC_FLAVOUR="${GHC_FLAVOUR:-9.12}"
# ghc-wasm-meta master on 2026-10-12. Its autogen.json pins
# wasm32-wasi-ghc 9.12.4.20260731, wasi-sdk, binaryen 133, node, cabal 3.14.2.
GHC_WASM_META_REF="${GHC_WASM_META_REF:-8079eb96bbc63823d99ad8acaff0765532625474}"
GHC_WASM_META_REPO="${GHC_WASM_META_REPO:-https://gitlab.haskell.org/haskell-wasm/ghc-wasm-meta.git}"
HLEDGER_VERSION="2.0.2"
HLEDGER_TAG="hledger-$HLEDGER_VERSION"
HLEDGER_COMMIT="0e791eb695be0662f89690798fc5c2c6c8d94c7a"
HLEDGER_REPO="${HLEDGER_REPO:-https://github.com/hledgerorg/hledger.git}"
JOBS="${JOBS:-$(nproc 2>/dev/null || echo 2)}"

say() { printf '==> %s\n' "$*"; }
die() { printf '\nbuild.sh: %s\n' "$*" >&2; exit 1; }

# --- 1. toolchain -----------------------------------------------------------
if [ ! -x "$GHC_WASM_PREFIX/wasm32-wasi-ghc/bin/wasm32-wasi-ghc" ]; then
  say "installing ghc-wasm-meta $GHC_WASM_META_REF (FLAVOUR=$GHC_FLAVOUR) into $GHC_WASM_PREFIX"
  command -v unzstd >/dev/null || die "ghc-wasm-meta's setup.sh needs unzstd (apt-get install zstd)"
  command -v jq >/dev/null || die "ghc-wasm-meta's setup.sh needs jq"
  command -v unzip >/dev/null || die "ghc-wasm-meta's setup.sh needs unzip"
  meta="$(mktemp -d)"
  trap 'rm -rf "$meta"' EXIT
  # Fetched with git, not as GitLab's archive tarball: that URL can answer with a
  # bot-check page, and git verifies that the content is the pinned commit.
  git init --quiet "$meta"
  git -C "$meta" fetch --quiet --depth 1 "$GHC_WASM_META_REPO" "$GHC_WASM_META_REF"
  git -C "$meta" checkout --quiet --detach FETCH_HEAD
  [ "$(git -C "$meta" rev-parse HEAD)" = "$GHC_WASM_META_REF" ] || die "ghc-wasm-meta is not at $GHC_WASM_META_REF"
  PREFIX="$GHC_WASM_PREFIX" FLAVOUR="$GHC_FLAVOUR" bash "$meta/setup.sh"
fi
# shellcheck disable=SC1091
. "$GHC_WASM_PREFIX/env"
say "toolchain: $(wasm32-wasi-ghc --version)"
say "           cabal $(wasm32-wasi-cabal --numeric-version), $(wasm-opt --version)"
POST_LINK="$(wasm32-wasi-ghc --print-libdir)/post-link.mjs"
[ -f "$POST_LINK" ] || die "post-link.mjs not found at $POST_LINK"

# --- 2. hledger sources -----------------------------------------------------
src="$artifacts/vendor/hledger"
if [ ! -d "$src/.git" ]; then
  say "cloning $HLEDGER_TAG"
  mkdir -p "$(dirname "$src")"
  git clone --quiet --depth 1 --branch "$HLEDGER_TAG" "$HLEDGER_REPO" "$src"
fi
actual="$(git -C "$src" rev-parse HEAD)"
[ "$actual" = "$HLEDGER_COMMIT" ] || die "$src is at $actual, expected $HLEDGER_TAG = $HLEDGER_COMMIT (move an older checkout away to clone the new one)"
git -C "$src" diff --quiet || die "$src has local modifications; it must be a pristine $HLEDGER_TAG"
say "hledger sources: $HLEDGER_TAG ($actual)"

# --- 3. build ---------------------------------------------------------------
say "building hledger-reactor and hledger-cli (-j$JOBS)"
wasm32-wasi-cabal update >/dev/null
wasm32-wasi-cabal build hledger-reactor hledger-cli \
  --project-dir="$project" \
  --builddir="$artifacts/dist-newstyle" \
  -j"$JOBS"
linked_module() { # executable name, destination
  local linked
  linked="$(wasm32-wasi-cabal list-bin "$1" --project-dir="$project" --builddir="$artifacts/dist-newstyle")"
  [ -f "$linked" ] || die "no module at $linked"
  cp "$linked" "$2"
}
linked_module hledger-reactor "$artifacts/hledger-reactor.unopt.wasm"
linked_module hledger-cli "$artifacts/hledger.unopt.wasm"

# --- 4. JSFFI glue ----------------------------------------------------------
# Generated from the linked reactor; wasm-opt afterwards does not invalidate it
# (the glue only names imports/exports, which -Oz keeps).
say "generating JSFFI glue"
node "$POST_LINK" -i "$artifacts/hledger-reactor.unopt.wasm" -o "$artifacts/hledger-reactor.jsffi.mjs"

# --- 5. optimise + report ---------------------------------------------------
# Features come from the module's target_features section (kept by the
# toolchain's link flags), so -Oz cannot introduce instructions the linked
# module did not already use.
say "wasm-opt -Oz"
wasm-opt -Oz "$artifacts/hledger-reactor.unopt.wasm" -o "$artifacts/hledger-reactor.wasm"
wasm-opt -Oz "$artifacts/hledger.unopt.wasm" -o "$artifacts/hledger.wasm"

node --input-type=module - "$artifacts/hledger-reactor.wasm" "$artifacts/hledger-reactor.jsffi.mjs" "$artifacts/hledger.wasm" <<'EOF'
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { brotliCompressSync, gzipSync, constants } from 'node:zlib';
const mib = (n) => (n / 1048576).toFixed(2) + ' MiB';
for (const f of process.argv.slice(2)) {
  const b = readFileSync(f);
  const gz = gzipSync(b, { level: 9 }).length;
  const br = brotliCompressSync(b, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: b.length } }).length;
  console.log(`${f.split('/').pop()}\n    size    ${b.length} (${mib(b.length)})  gzip-9 ${gz} (${mib(gz)})  brotli-11 ${br} (${mib(br)})\n    sha256  ${createHash('sha256').update(b).digest('hex')}`);
}
EOF

if [ -n "${ENGINE_OUT:-}" ]; then
  mkdir -p "$ENGINE_OUT"
  cp "$artifacts/hledger-reactor.wasm" "$artifacts/hledger-reactor.jsffi.mjs" "$artifacts/hledger.wasm" "$ENGINE_OUT/"
  say "copied to $ENGINE_OUT"
fi
say "done"
