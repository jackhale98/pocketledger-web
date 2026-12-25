#!/bin/sh
# Put the pinned hledger engine into public/wasm/, verified against wasm.lock:
#   hledger-reactor.wasm + hledger-reactor.jsffi.mjs   the engine the app runs
#   hledger.wasm                                       the CLI module it falls back to
#
# Each file comes from the first place that has the pinned sha256: public/wasm itself,
# a local build in $ENGINE_DIR (default engine/artifacts, where build.sh leaves it), or
# the release URL in wasm.lock. A download with another checksum is an error. Files that
# don't match wasm.lock are never left in public/wasm, so two hledger versions can't mix.
#
#   ENGINE_DIR=/some/dir sh engine/scripts/fetch.sh     use local files, e.g. before the release exists
#   ENGINE_ALLOW_UNPINNED=1 sh engine/scripts/fetch.sh  use all three files from $ENGINE_DIR whatever
#                                                       their checksums (local experiments, CI of a new build)
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
root=$(CDPATH= cd -- "$here/../.." && pwd)
lock="$root/engine/wasm.lock"
out_dir="$root/public/wasm"
local_dir="${ENGINE_DIR:-$root/engine/artifacts}"
files="hledger.wasm hledger-reactor.wasm hledger-reactor.jsffi.mjs"
mkdir -p "$out_dir"

get() { sed -n "s/^$1 *= *\"\(.*\)\"$/\1/p" "$lock" | head -n1; }
sum() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
matches() { [ -f "$1" ] && [ "$(sum "$1")" = "$2" ]; }

if [ "${ENGINE_ALLOW_UNPINNED:-0}" = "1" ]; then
  for f in $files; do [ -f "$local_dir/$f" ] || { echo "ENGINE_ALLOW_UNPINNED=1 needs $local_dir/$f" >&2; exit 1; }; done
  for f in $files; do cp "$local_dir/$f" "$out_dir/$f"; echo "$f: using UNPINNED local file ($(sum "$out_dir/$f"))"; done
  exit 0
fi

# place NAME SHA256 URL: 0 when public/wasm/NAME is the pinned file, 1 when it can't be had.
place() {
  dest="$out_dir/$1"
  if matches "$dest" "$2"; then echo "$1: already present and verified ($2)"; return 0; fi
  rm -f "$dest"
  if matches "$local_dir/$1" "$2"; then
    cp "$local_dir/$1" "$dest"; echo "$1: using verified local file $local_dir/$1"; return 0
  fi
  [ ! -f "$local_dir/$1" ] || echo "$1: $local_dir/$1 is not the pinned build; downloading instead"
  echo "$1: downloading $3"
  n=0
  until curl -fsSL --retry 3 -o "$dest.download" "$3"; do
    n=$((n+1)); [ $n -lt 4 ] || { rm -f "$dest.download"; echo "$1: download failed" >&2; return 1; }; sleep $((n*2))
  done
  got=$(sum "$dest.download")
  if [ "$got" != "$2" ]; then
    rm -f "$dest.download"
    echo "$1: CHECKSUM MISMATCH. expected $2, got $got" >&2
    exit 1
  fi
  mv "$dest.download" "$dest"
  echo "$1: downloaded and verified ($got)"
}

# Drop files of another build first, so a failed download can't leave them behind.
matches "$out_dir/hledger.wasm" "$(get sha256)" || rm -f "$out_dir/hledger.wasm"
matches "$out_dir/hledger-reactor.wasm" "$(get reactor_sha256)" || rm -f "$out_dir/hledger-reactor.wasm"
matches "$out_dir/hledger-reactor.jsffi.mjs" "$(get reactor_jsffi_sha256)" || rm -f "$out_dir/hledger-reactor.jsffi.mjs"

place hledger.wasm "$(get sha256)" "$(get url)" || exit 1
if ! { place hledger-reactor.wasm "$(get reactor_sha256)" "$(get reactor_url)" &&
       place hledger-reactor.jsffi.mjs "$(get reactor_jsffi_sha256)" "$(get reactor_jsffi_url)"; }; then
  rm -f "$out_dir/hledger-reactor.wasm" "$out_dir/hledger-reactor.jsffi.mjs"
  echo "reactor engine not available; the app uses the CLI engine"
fi
