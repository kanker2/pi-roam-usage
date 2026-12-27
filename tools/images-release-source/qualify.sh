#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Execute the release checks serially. Keep reports on failure; never publish.
set -euo pipefail
here=$(cd -- "$(dirname -- "$0")" && pwd -P)
[[ $# == 4 ]] || { echo "Usage: $0 VERIFIED_PACK BOOTSTRAP REFERENCE_WASM EMPTY_REPORT_DIR" >&2; exit 2; }
pack=$(realpath -- "$1"); bootstrap=$(realpath -- "$2"); reference=$(realpath -- "$3"); report=$(realpath -- "$4")
[[ -d "$report" && -z $(ls -A -- "$report") ]]
for dir in "$pack" "$bootstrap" "$report"; do
    if git -C "$dir" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
        echo "Keep rebuild inputs and receipts outside Git: $dir" >&2; exit 1
    fi
done
wrapper="$pack/objects/magick-wasm-0.0.47/dist/index.js"
"$here/pack.py" reference "$reference" > "$report/reference.json"
node "$here/smoke.mjs" "$wrapper" "$reference" > "$report/reference-smoke.json"

build() {
    local out=$1 mode=$2
    shift 2
    mkdir "$out"
    if ! "$here/container.sh" run "$bootstrap" "$pack" "$out" "$mode" "$@" > "$out.log" 2>&1; then
        tail -n 60 "$out.log" >&2
        return 1
    fi
    node "$here/smoke.mjs" "$wrapper" "$out/magick.wasm" "$reference" > "$out/smoke.json"
}

build "$report/baseline" baseline
match=false
if cmp -s "$reference" "$report/baseline/magick.wasm"; then match=true; fi
printf '{"byte_identical":%s}\n' "$match" > "$report/baseline-comparison.json"

scratch=$(mktemp -d -- /tmp/images-edits.XXXXXX)
trap 'rm -rf -- "$scratch"' EXIT
for name in de265 glib heif lqr raw; do
    edits="$scratch/$name"
    mkdir -p "$edits"
    cp -a "$pack/source/$name" "$edits/$name"
    # Put a marker in a real, reachable function without changing its return
    # value or ABI. Verify the archive selected by wasm-ld and the final bytes.
    python3 - "$edits/$name" "$name" > "$report/$name.patch" <<'PY'
import difflib
from pathlib import Path
import sys
root, name = Path(sys.argv[1]), sys.argv[2]
probes = {
    'de265': ('libde265/de265.cc', 'de265_get_version(void)'),
    'glib': ('glib/gmem.c', 'g_malloc (gsize n_bytes)'),
    'heif': ('libheif/api/libheif/heif_library.cc', 'heif_get_version()'),
    'lqr': ('lqr/lqr_carver.c', 'lqr_carver_resize(LqrCarver *r, gint w1, gint h1)'),
    'raw': ('src/utils/utils_libraw.cpp', 'LibRaw::version()'),
}
file, function = probes[name]
path = root / file
before = path.read_text()
anchor = function + (' {' if name == 'raw' else '\n{')
if before.count(anchor) != 1:
    raise SystemExit(f'expected one matching function in {file}')
marker = f'images-release-relink-{name}-v1'
after = before.replace(anchor, anchor + f'\n  static const volatile char images_probe[] = "{marker}";\n  (void) images_probe[0];\n ')
path.write_text(after)
sys.stdout.writelines(difflib.unified_diff(before.splitlines(True), after.splitlines(True), f'a/{file}', f'b/{file}'))
PY
    out="$report/$name"
    build "$out" "$name" "$edits"
    case $name in
        glib) archive=libglib-2.0.a ;;
        lqr) archive=liblqr-1.a ;;
        raw) archive=libraw_r.a ;;
        *) archive="lib$name.a" ;;
    esac
    old=$(awk -v file="$archive" '$2 == file { print $1 }' "$out/sdk-original.sha256")
    new=$(awk -v file="$archive" '$2 == file { print $1 }' "$out/sdk-selected.sha256")
    [[ -n "$old" && -n "$new" && "$old" != "$new" ]]
    grep -F "/tmp/dependencies/lib/$archive(" "$out/why-extract.tsv" > "$out/selected-members.tsv"
    grep -aqF "images-release-relink-$name-v1" "$out/magick.wasm"
    ! cmp -s "$report/baseline/magick.wasm" "$out/magick.wasm" || exit 1
    printf '{"component":"%s","archive":"%s","original_sha256":"%s","replacement_sha256":"%s","marker_in_wasm":true}\n' \
        "$name" "$archive" "$old" "$new" > "$out/replacement.json"
done
[[ $match == true ]] || { echo 'Baseline passed ABI/codec smoke but differs from the shipped WASM; inspect receipts.' >&2; exit 1; }
