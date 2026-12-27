# Images codec source and relinking pack

This pack is a review candidate for the Images plugin’s PiClaw scalar ImageMagick codec. It contains editable native sources, linkable inputs and instructions for replacing the statically linked libraries. The approved Emscripten image has not run on the ARM64 preparation host. The baseline byte match, five modified builds, installed-plugin test and distribution approval are open gates.

This software includes ImageMagick by ImageMagick Studio LLC. This software is based in part on the work of the Independent JPEG Group. This software is based in part on the work of the FreeType Team.

## What the pack accompanies

The reference is the 15,626,489-byte wasm32 Q8 binary from PiClaw commit `95f16013cdc39c86ba20a7af0ed96a3c189eaa7c`, Git blob `ac5a0f89adfdd89d21a7665f0a91199729af30b6`, SHA-256 `13398230634755ad009ec79b6d3bf7ceff3bc1a836a94edf6bcd39ff020bddd2`. The pack does not carry the distributed WASM. The accompanying Images checkout supplies the editable plugin integration under `plugins/images/` and loads the WASM from `plugins/images/vendor/raster-codec-scalar.wasm`. The plugin denotes the matching pack beside that binary when approved; neither needs to embed the other’s commit hash.

- `source/` holds nine full pinned Git snapshots: libde265, GLib (including internal PCRE), libheif, liblqr, LibRaw, OpenJPH, ImageMagick, Magick.Native and the TypeScript `magick-wasm` wrapper. `build/inputs.json` fixes the snapshot revisions, download URLs, lengths and SHA-256 values.
- `objects/wasm-x86-static.zip` is the intact ImageMagick Dependencies 2026.12.05.2320 SDK; it includes static archives, headers, pkg-config files and 24 licence files. The SDK provides the remaining linkable objects. The included five editable LGPL-related trees also accompany their object copies in the SDK. `evidence/input-sbom.json` is the original CycloneDX **input** SBOM. The intended link replaces OpenJPH with the scalar build of the same revision. The SBOM alone does not establish which archives or archive members contribute to the output.
- `objects/magick-wasm-0.0.47/` holds the unchanged public ESM `dist/index.js`, `dist/index.d.ts`, package metadata and notices. This subset has no stock WASM or CommonJS entry point; load ESM directly with the supplied codec bytes. `source/magick-wasm/` is the editable binding source.
- `notices/` holds the PiClaw MIT and original codec notices plus the GLib PCRE and LibRaw notices. The SDK and source trees retain their own licences. The MIT terms in `notices/AUTHORED-MIT.txt` cover the authored pack tooling. LibRaw’s own COPYRIGHT describes LGPL 2.1 / CDDL 1.0 alternatives; consult the component files rather than relying on the SBOM’s licence labels. resvg and Inter are separate, with notices next to their use in the plugin.
- `build/` holds independent MIT drivers. They implement the documented compiler and linker settings. The unlicensed-at-source `ImageMagick/Dependencies` scripts are referenced by exact revision and hash, not copied. The PiClaw recipe and published earlier libheif qualification are also cited. That earlier job is evidence about PiClaw’s build, not a qualification of this pack.

## Assemble and inspect

From the release-tools checkout, with Python 3.11+, Git and curl:

```sh
pack=plugins/images/release-source/pack.py
scratch=$(mktemp -d /tmp/images-source.XXXXXX)
"$pack" fetch "$scratch/cache" --with-reference
"$pack" assemble "$scratch/cache" "$scratch/candidate"
"$pack" verify "$scratch/candidate" --extract "$scratch/extracted"
```

`fetch` refuses any cached file that differs from its pin. Omit `--with-reference` to assemble without downloading the WASM. `assemble` and `verify` work offline, require output outside Git, and do not publish. The archive uses sorted paths, fixed ownership, modes and timestamps, and a gzip header with no filename or timestamp. Use the same Python/zlib versions for byte-for-byte pack assembly. Source snapshots retain contents and executable bits. The build separately restores the pinned ImageMagick release-date mtime. The detached manifest is identical to the one in the archive; `SHA256SUMS` records the release-asset digests. Verify a received digest against a separately trusted value before extracting. Internal sums can detect damage; they do not authenticate the publisher.

From an extracted pack, `sha256sum --strict -c SHA256SUMS` checks all packed files. `build/pack.py reference /path/to/codec.wasm` checks both the exact codec digest and Git blob. `node build/smoke.mjs objects/magick-wasm-0.0.47/dist/index.js /path/to/codec.wasm` checks Q8, the release date, liquid rescale and PNG, JPEG, WebP and AVIF round trips through the stock ESM bindings.

## Rebuild or replace a library offline

Run on native Linux x86-64 with Docker. The pinned image is `emscripten/emsdk:6.0.6` at the digest in `build/toolchain.lock`. Preparation downloads from a signed Ubuntu snapshot and fetches hash-pinned CMake 4.3.4, Meson 1.11.1 and Ninja 1.13.0 wheels. The build containers have no network, run serially at two CPUs and at most 3 GiB, and keep the source pack, tool cache and edited inputs read-only. Package installation is inside each disposable container. The build itself drops to the invoking UID and GID. Keep the pack, bootstrap cache and receipts outside Git. Retain the checked bootstrap cache to rebuild without network access.

```sh
p="$scratch/extracted"
mkdir "$scratch/bootstrap" "$scratch/baseline"
"$p/build/container.sh" prepare "$scratch/bootstrap"
"$p/build/container.sh" run "$scratch/bootstrap" "$p" "$scratch/baseline" baseline
cmp "$scratch/cache/raster-codec-scalar.wasm" "$scratch/baseline/magick.wasm"
```

The baseline installs the SDK into a clean `/tmp/dependencies`, rebuilds scalar OpenJPH, rebuilds ImageMagick Q8 with no Git metadata in the build location, and relinks Magick.Native. The container saves `magick.wasm`, generated `magick.js`, archive digests and tool versions, including the resolved Ubuntu packages. A functional baseline with different bytes requires investigation; it is not evidence of byte-for-byte reproducibility.

Copy a tree to a new edit directory, edit that copy and pass its top-level parent:

```sh
mkdir "$scratch/edits" "$scratch/heif-replacement"
cp -a "$p/source/heif" "$scratch/edits/heif"
# Edit files in "$scratch/edits/heif" now.
"$p/build/container.sh" run "$scratch/bootstrap" "$p" "$scratch/heif-replacement" heif "$scratch/edits"
node "$p/build/smoke.mjs" "$p/objects/magick-wasm-0.0.47/dist/index.js" \
  "$scratch/heif-replacement/magick.wasm" "$scratch/cache/raster-codec-scalar.wasm"
```

The replacement modes are `de265`, `glib`, `heif`, `lqr`, `raw` and `all`. A named mode takes that tree from the edit directory if present and otherwise uses the packed tree. `de265` rebuilds libheif against the substituted headers. `glib` rebuilds liblqr and retains the SDK’s libffi and zlib. `raw` reinstalls both archives; Magick.Native uses `libraw_r.a`. `all` builds every one of the five and takes any provided edits. Do not assume an incompatible ABI change will work without adapting the dependants and binding.

`build/qualify.sh PACK BOOTSTRAP REFERENCE_WASM EMPTY_REPORT_DIR` builds a pristine baseline once and five independent probe edits. It records each edit, change in archive digest, selected archive members reported by `wasm-ld`, presence of the modified marker in the final WASM, and the stock binding smoke results. The reference graph and smoke are checks on compatibility, not exhaustive codec tests. A release reviewer still needs to stage the actual Images plugin with at least the baseline and one modified WASM and exercise its recipes in Pi Roam. Keep the original binary outside the qualification checkout when its Git history is distributed.

## Install a compatible replacement

Work in a local copy of Images. Replace `plugins/images/vendor/raster-codec-scalar.wasm` with the rebuilt `magick.wasm`. Stage the modified plugin using the normal local-source plugin workflow, then enable it and run an Images recipe. The runtime reads the local file; catalogue release verification tests for the shipped digest are expected to fail after a local substitution. Retain the licence and attribution files. Recipients can inspect and debug their changes under the covered libraries’ terms.

The public ESM bindings already contain Emscripten glue for compatible replacements. If an ABI edit needs new glue, copy the editable `source/magick-wasm/` tree outside the pack. With Bun installed, `build/prepare-glue.sh PACK NATIVE_OUTPUT EDITABLE_WRAPPER` runs the pinned Magick.Native generator, installs native declarations and constants, maps the fresh Q8 `magick.js` to `@dlemstra/magick-native/x86`, and supplies an explicit unavailable stub for the unused wasm64 path. Build that local wrapper with the command printed by the helper. It does not use the upstream authenticated GitHub Packages endpoint or attempt a stock npm rebuild. Treat the new wrapper as experimental until tested alongside its WASM and the plugin.

## Distribution review

Publish nothing from this candidate. First verify the clean native build, each probe, the plugin installation, the completeness and redistribution terms of the inputs, the build-script licensing question and the plan for equivalent source access. The absence of a licence in the Dependencies scripts repository leaves a rights question; the original MIT driver does not settle whether the historical scripts must accompany the distribution. Check other package and mirror channels separately. If approved, use an immutable, independently versioned source asset at the same distribution site as the WASM, verify anonymous access and its exact digest before exposing any new binary-bearing Git object, and retain prior packs while the binaries remain distributed.
