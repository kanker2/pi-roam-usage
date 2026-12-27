// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [, , wrapper, wasm, comparison] = process.argv;
assert(wrapper && wasm, "usage: node smoke.mjs WRAPPER_INDEX_JS CODEC_WASM [REFERENCE_WASM]");
const bytes = await readFile(wasm);
const module = await WebAssembly.compile(bytes);
if (comparison) {
	const reference = await WebAssembly.compile(await readFile(comparison));
	const shape = (entries) => entries.map((entry) => JSON.stringify(entry)).sort();
	assert.deepEqual(shape(WebAssembly.Module.imports(module)), shape(WebAssembly.Module.imports(reference)));
	assert.deepEqual(shape(WebAssembly.Module.exports(module)), shape(WebAssembly.Module.exports(reference)));
}
const { ImageMagick, Magick, MagickColors, MagickFormat, Quantum, initializeImageMagick } = await import(
	pathToFileURL(resolve(wrapper)).href
);
await initializeImageMagick(bytes);
assert.equal(Quantum.depth, 8);
assert.match(Magick.imageMagickVersion, /ImageMagick 7\.1\.2-37 Q8 wasm32 20261206\b/);

const encodings = [MagickFormat.Png, MagickFormat.Jpeg, MagickFormat.WebP, MagickFormat.Avif];
for (const format of encodings) {
	const encoded = ImageMagick.read(MagickColors.DarkSlateBlue, 24, 18, (image) => {
		image.liquidRescale(16, 12);
		assert.equal(image.width, 16);
		assert.equal(image.height, 12);
		return image.write(format, (bytes) => Buffer.from(bytes));
	});
	assert(encoded.length > 32);
	ImageMagick.read(encoded, (image) => {
		assert.equal(image.width, 16);
		assert.equal(image.height, 12);
	});
}
console.log(
	JSON.stringify({
		sha256: createHash("sha256").update(bytes).digest("hex"),
		version: Magick.imageMagickVersion,
		quantum: Quantum.depth,
		roundTrips: encodings,
		liquidRescale: true,
		referenceImportExportShapeCompared: Boolean(comparison),
	}),
);
