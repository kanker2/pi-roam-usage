#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Prepare a local scalar native-module mapping for an editable magick-wasm tree.
set -euo pipefail
[[ $# == 3 ]] || { echo "Usage: $0 PACK NATIVE_OUTPUT EDITABLE_WRAPPER" >&2; exit 2; }
pack=$(realpath -- "$1"); native=$(realpath -- "$2"); wrapper=$(realpath -- "$3")
for dir in "$pack" "$native" "$wrapper"; do
    [[ -d "$dir" ]]
    if git -C "$dir" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
        echo "Work from a private extracted copy, outside Git: $dir" >&2; exit 1
    fi
done
[[ -s "$native/magick.js" && -s "$native/magick.wasm" && -s "$wrapper/src/index.ts" ]]
source="$pack/source/magick-native"
package="$wrapper/node_modules/@dlemstra/magick-native"
[[ ! -e "$package" && ! -L "$package" ]]
mkdir -p "$package"/{x86,x64}
# Run the pinned generator directly with Bun; all its imports are built-ins or local.
bun "$source/src/wasm-file-creator/src/index.ts" "$source/src/Magick.Native" "$package"
cp "$native/magick.js" "$package/x86/magick.js"
# These runtime exports are intentionally absent in the scalar build. The root
# supplies types; x64 exists so the wrapper's unused import still resolves.
printf 'export {};\n' > "$package/magick.js"
printf 'export default async function unavailable() { throw new Error("This local wrapper contains no wasm64 build"); }\n' \
    > "$package/x64/magick.js"
python3 - "$source/publish/wasm/package.json" "$package/package.json" <<'PY'
import json
from pathlib import Path
import sys
source = json.loads(Path(sys.argv[1]).read_text())
source['version'] = '0.0.0-local-scalar'
Path(sys.argv[2]).write_text(json.dumps(source, indent=2) + '\n')
PY
printf '%s\n' "Local native mapping: $package" \
    'Use `bun build ./src/index.ts --target=browser --outfile ./replacement.js --define import.meta={}` from the editable wrapper.' \
    "Pass the bytes from $native/magick.wasm to the local module."
