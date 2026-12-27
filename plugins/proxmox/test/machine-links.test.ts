import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
	constant,
	BACKGROUND_CONTEXT as context,
	defineFacet,
	type ThingId,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { makeThing, makeWorkspace, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import { SshHost } from "@earendil-works/pi-roam/v1/ssh";
import { owner, Place, person, TEST_PLACES, testServer } from "@earendil-works/pi-roam/v1/testing";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { ClusterKind, EMPTY_PROXMOX_HEALTH_STATUS, ProxmoxDraft } from "../contract.ts";
import { migrateClusterRecord } from "../server.ts";

it("retains the saved vault reference and credential-write fence when migrating a v3 cluster", () => {
	const record = {
		baseUrl: "https://pve.example.invalid:8006/api2/json",
		origin: "https://pve.example.invalid:8006",
		connectionRevision: "source-epoch",
		credentialWriteFence: "synthetic-write-fence",
		tokenId: "fixture@pve!standin",
		secretToken: "synthetic-vault-reference",
		tokenHint: "fixture-only",
		allowInsecureTls: false,
		readOnly: true,
		allowDestructive: false,
		status: EMPTY_PROXMOX_HEALTH_STATUS,
	};
	assert.deepEqual(migrateClusterRecord(record, 3), { ...record, machineLinks: [] });
	assert.deepEqual(migrateClusterRecord({ ...record, connectionRevision: null }, 3), {
		...record,
		connectionRevision: null,
		machineLinks: [],
	});
});

it("links one reviewed guest registration in one source and workspace with native Edit and SSH Machine Use", async (test) => {
	const guest = { type: "qemu", vmid: 117, name: "Fixture guest", node: "fixture-node" } as const;
	const slot = { type: guest.type, vmid: guest.vmid };
	const registered = { ...guest, uid: "abcdefghijklmnopqrst", rtime: 1_800_000_000_123 };
	let rows: Record<string, unknown>[] = [registered];
	let wait: { seen: () => void; proceed: Promise<void> } | undefined;
	const calls: string[] = [];
	const pve = createServer(async (req, res) => {
		calls.push(`${req.method} ${req.url}`);
		const snapshot = rows;
		if (wait) {
			wait.seen();
			await wait.proceed;
		}
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify({ data: snapshot }));
	});
	await new Promise<void>((resolve) => pve.listen(0, "127.0.0.1", resolve));
	test.after(() => new Promise<void>((resolve, reject) => pve.close((err) => (err ? reject(err) : resolve()))));
	const address = pve.address();
	assert.ok(address && typeof address !== "string");
	const root = await mkdtemp(join(tmpdir(), "proxmox-machine-links-"));
	test.after(() => rm(root, { recursive: true, force: true }));
	await stagePlugin(root, "proxmox");
	let sshCalls = 0;
	const rejectSsh = () => {
		sshCalls++;
		throw new Error("This fixture must never touch SSH settings or credentials");
	};
	let server = await testServer(
		{
			plugins: [root, TEST_PLACES],
			leaveOut: ["ssh"],
			facets: [
				{
					name: "pi.ssh",
					facet: defineFacet((host) =>
						thingServer(host, SshHost, {
							policy: { restrict: {} },
							implement: () => ({
								status: constant<"ready" | "unavailable">("ready"),
								address: rejectSsh,
								signIn: rejectSsh,
								hostKey: rejectSsh,
								problem: rejectSsh,
								setAddress: rejectSsh,
								setSignIn: rejectSsh,
							}),
						}),
					),
				},
			],
		},
		context,
	);
	test.after(() => server.close(context));
	const admin = await owner(server, context);
	const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const { here, elsewhere, cluster, other, machine, wrongMachine, device } = await server.host.root(
		async (ctx) => {
			const things = await ctx.get(Things, {});
			const draft = await ctx.get(ProxmoxDraft, {});
			const by = { kind: "person", person: admin.person } as const;
			const here = (
				await makeWorkspace(things, Place, { workspace: pi, name: "First workspace", by, input: {} }, ctx)
			).workspace;
			const elsewhere = (
				await makeWorkspace(things, Place, { workspace: pi, name: "Other workspace", by, input: {} }, ctx)
			).workspace;
			const makeCluster = async (name: string) => {
				const token = await draft.stageToken(
					{ tokenId: "fixture@pve!standin", secret: "fake-not-a-real-credential-00000000" },
					ctx,
				);
				return (
					await makeThing(
						things,
						ClusterKind,
						{
							workspace: pi,
							name,
							by,
							input: {
								baseUrl: `http://127.0.0.1:${address.port}`,
								tokenId: token.tokenId,
								tokenHandle: token.tokenHandle,
							},
						},
						ctx,
					)
				).thing;
			};
			const makeSsh = async (workspace: typeof here, name: string) =>
				(
					await makeThing(
						things,
						SshHost,
						{
							workspace,
							name,
							by,
							input: {
								address: { host: "fixture.invalid", user: "fixture" },
								hostKeys: [],
								signIn: { kind: "system" },
							},
						},
						ctx,
					)
				).thing;
			const cluster = await makeCluster("Cluster fixture");
			const other = await makeCluster("Second cluster fixture");
			const machine = await makeSsh(here, "Approved fixture Machine");
			const wrongMachine = await makeSsh(elsewhere, "Private machine label");
			const device = (
				await makeThing(things, ThisDevice, { workspace: pi, name: "Non-SSH fixture", by, input: {} }, ctx)
			).thing;
			return { here, elsewhere, cluster, other, machine, wrongMachine, device };
		},
		context,
		{ principal: admin },
	);
	const editor = await person(server, { name: "Source editor", role: "editor", in: [pi] }, context);
	const viewer = await person(server, { name: "Source viewer", role: "viewer", in: [pi] }, context);
	let client = await server.client(editor, context);
	const parts = { workspace: here, thing: cluster };
	const request = { guest, machine, revision: null };
	const unavailable = /machineLinkUnavailable/;
	const changed = /machineLinkReviewChanged/;
	const setRole = (thing: ThingId, role: "viewer" | "editor") =>
		server.host.root(
			async (ctx) => {
				const ws = await ctx.get(Workspace, { workspace: thing === cluster ? pi : here });
				await ws.setRole!({ thing, party: { kind: "person", person: editor.person }, role }, ctx);
			},
			context,
			{ principal: admin },
		);
	const revision = await client.root(async (ctx) => {
		const link = await ctx.get(ClusterKind.contract, parts);
		assert.equal(await link.machineLinkRevision!(slot, ctx), null);
		await assert.rejects(link.reviewMachineLink!({ ...request, machine: wrongMachine }, ctx), unavailable);
		await assert.rejects(link.reviewMachineLink!({ ...request, machine: device as MachineId }, ctx), unavailable);
		assert.deepEqual(calls, [], "scope and native type must be checked before calling Proxmox");
		for (const missing of [
			[{ ...registered, uid: undefined }],
			[{ ...registered, rtime: 0 }],
			[{ ...registered, lock: "create" }],
			[registered, { ...registered, vmid: 118 }],
		]) {
			rows = missing;
			await assert.rejects(link.reviewMachineLink!(request, ctx), /machineLinkIdentityMissing/);
		}
		rows = [registered];
		const preview = await link.reviewMachineLink!(request, ctx);
		assert.deepEqual(
			{ ...preview, review: "opaque" },
			{ review: "opaque", registration: registered.rtime, uidSuffix: "opqrst", name: "Approved fixture Machine" },
		);
		const fromWrongPlace = await ctx.get(ClusterKind.contract, { ...parts, workspace: elsewhere });
		const fromWrongSource = await ctx.get(ClusterKind.contract, { ...parts, thing: other });
		await assert.rejects(fromWrongPlace.saveMachineLink!({ review: preview.review }, ctx), changed);
		await assert.rejects(fromWrongSource.saveMachineLink!({ review: preview.review }, ctx), changed);
		const changedGuest = await link.reviewMachineLink!(request, ctx);
		rows = [{ ...registered, rtime: registered.rtime + 1 }];
		await assert.rejects(link.saveMachineLink!({ review: changedGuest.review }, ctx), /machineLinkGuestChanged/);
		rows = [registered];
		await setRole(machine, "viewer");
		await assert.rejects(link.saveMachineLink!({ review: preview.review }, ctx), unavailable);
		await setRole(machine, "editor");
		const accepted = await link.reviewMachineLink!(request, ctx);
		const concurrent = await link.reviewMachineLink!(request, ctx);
		const revision = await link.saveMachineLink!({ review: accepted.review }, ctx);
		await assert.rejects(link.saveMachineLink!({ review: accepted.review }, ctx), changed);
		await assert.rejects(link.saveMachineLink!({ review: concurrent.review }, ctx), changed);
		await assert.rejects(fromWrongPlace.openMachineLink!({ guest, revision }, ctx), changed);
		await assert.rejects(fromWrongSource.openMachineLink!({ guest, revision }, ctx), changed);
		assert.equal(await link.openMachineLink!({ guest, revision }, ctx), machine);
		return revision;
	}, context);

	server = await server.restart(context);
	client = await server.client(editor, context);
	const viewClient = await server.client(viewer, context);
	await client.root(async (ctx) => {
		const link = await ctx.get(ClusterKind.contract, parts);
		assert.equal(await link.machineLinkRevision!(slot, ctx), revision);
		assert.equal(
			await link.openMachineLink!({ guest, revision }, ctx),
			machine,
			"the vault and association survive a server restart",
		);
		await viewClient.root(async (vc) => {
			const viewed = await vc.get(ClusterKind.contract, parts);
			for (const key of [
				"machineLinkRevision",
				"reviewMachineLink",
				"saveMachineLink",
				"openMachineLink",
				"forgetMachineLink",
			] as const)
				assert.equal(viewed[key], undefined);
		}, context);
		await server.host.root(
			async (ownerCtx) =>
				(await ownerCtx.get(Things, {})).rename({ thing: machine, name: "Renamed Machine" }, ownerCtx),
			context,
		);
		assert.equal(await link.openMachineLink!({ guest, revision }, ctx), machine);
		for (const replacement of [
			{ ...registered, uid: "bcdefghijklmnopqrstu" },
			{ ...registered, rtime: registered.rtime + 1 },
		]) {
			rows = [replacement];
			await assert.rejects(link.openMachineLink!({ guest, revision }, ctx), /machineLinkGuestChanged/);
		}
		rows = [registered];
		const seen = Promise.withResolvers<void>();
		const proceed = Promise.withResolvers<void>();
		wait = { seen: seen.resolve, proceed: proceed.promise };
		const rejected = assert.rejects(link.openMachineLink!({ guest, revision }, ctx), unavailable);
		await seen.promise;
		try {
			await setRole(machine, "viewer");
		} finally {
			wait = undefined;
			proceed.resolve();
		}
		await rejected;
		await setRole(machine, "editor");
		const staleConnection = await link.reviewMachineLink!({ ...request, revision }, ctx);
		await link.setSafety!({ readOnly: false }, ctx);
		await assert.rejects(link.openMachineLink!({ guest, revision }, ctx), changed);
		await assert.rejects(link.saveMachineLink!({ review: staleConnection.review }, ctx), changed);
		const beforeRemoval = await link.reviewMachineLink!({ ...request, revision }, ctx);
		await server.host.root(
			async (ownerCtx) => (await ownerCtx.get(Things, {})).remove({ thing: machine }, ownerCtx),
			context,
		);
		await assert.rejects(link.openMachineLink!({ guest, revision }, ctx), unavailable);
		await assert.rejects(link.saveMachineLink!({ review: beforeRemoval.review }, ctx), unavailable);
		const noRequest = calls.length;
		await link.forgetMachineLink!({ guest: slot, revision }, ctx);
		assert.equal(await link.machineLinkRevision!(slot, ctx), null);
		assert.equal(calls.length, noRequest);
		await setRole(cluster, "viewer");
	}, context);
	await client.root(async (ctx) => {
		const seen = await ctx.get(ClusterKind.contract, parts);
		assert.equal(seen.saveMachineLink, undefined);
		assert.equal(seen.openMachineLink, undefined);
		assert.equal(seen.forgetMachineLink, undefined);
	}, context);
	assert.ok(calls.length > 0);
	assert.ok(calls.every((call) => call === "GET /api2/json/cluster/resources?type=vm"));
	assert.equal(sshCalls, 0);
});
