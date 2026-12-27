import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { testServer } from "@earendil-works/pi-roam/v1/testing";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";

it("builds the staged Voice web facet with only production host packages", async () => {
	const root = await mkdtemp(join(tmpdir(), "voice-stage-"));
	try {
		await stagePlugin(root, "voice");
		// The test server selects the staged plugin for this case even though its shipping default is off.
		const server = await testServer({ plugins: [root] }, ctx);
		try {
			// Exercise the real plugin bundler. Component tests bundle imports from the checkout instead.
			const built = await server.apply(ctx);
			const web = built.steps.find((step) => step.name === "web")?.hosts[0];
			assert.ok(web?.kind === "reloaded");
			assert.deepEqual(server.errors, []);
			assert.deepEqual(web.report.failed, []);
		} finally {
			await server.close(ctx);
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
