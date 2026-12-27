// SPDX-License-Identifier: MIT
// The origin and transport safeguards and Gitea API conventions adapt
// kit/network.ts and providers/gitea.ts from oddship/pi-roam-plugins
// (Copyright (c) 2026 pi-roam-plugins contributors, MIT).
import { X509Certificate } from "node:crypto";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import { checkServerIdentity, connect as tlsConnect } from "node:tls";

export type Repository = { name: string; public: boolean; description: string; website: string };
export type Collected = {
	repo: Repository;
	items: { number: number; pr: boolean; title: string; updated: number; created: number }[];
	stars: number | null;
	partial: boolean;
};
export type Write = {
	kind: "create" | "fork" | "edit";
	owner: string;
	name: string;
	source?: string;
	description?: string;
	website?: string;
	expectedDescription?: string;
	expectedWebsite?: string;
};

type ErrorKind = "rate" | "denied" | "missing" | "conflict" | "failed" | "invalid";
const messages: Record<ErrorKind, string> = {
	rate: "Gitea rate limit",
	denied: "Gitea access denied",
	missing: "Gitea resource not found or no longer accessible",
	conflict: "Gitea repository conflict",
	failed: "Gitea request failed",
	invalid: "Invalid Gitea request or response",
};
export class ApiError extends Error {
	readonly kind: ErrorKind;
	readonly retryAt?: number;

	constructor(kind: ErrorKind, retryAt?: number) {
		super(messages[kind]);
		this.name = "ApiError";
		this.kind = kind;
		this.retryAt = retryAt;
	}
}

const DAY = 86_400_000;
const RECENT = 30 * DAY;
const DISCOVERY_PAGES = 100;
const ITEM_PAGES = 20;
const LIMIT = 50;
const MAX_BODY = 2 * 1024 * 1024;
const PREFIX = "/api/v1";

// The operator chooses the instance; private DNS and .local are intentional.
// This is not a DNS/IP egress policy. Use normal Node TLS trust (including
// enterprise roots installed for Node); never relax certificate verification.
export function normalizeOrigin(origin: string): string {
	if (
		typeof origin !== "string" ||
		origin.trim() !== origin ||
		!/^https:\/\/[a-z\d.-]+(?::\d{1,5})?\/?$/i.test(origin)
	) {
		throw new ApiError("invalid");
	}
	let url: URL;
	try {
		url = new URL(origin);
	} catch {
		throw new ApiError("invalid");
	}
	const labels = url.hostname.split(".");
	const suffix = labels.at(-1) ?? "";
	if (
		url.port === "0" ||
		url.hostname.length > 253 ||
		labels.length < 2 ||
		!labels.every((label) => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(label)) ||
		!/^[a-z]{2,63}$/.test(suffix) ||
		suffix === "localhost" ||
		url.hostname === "metadata.google.internal"
	) {
		throw new ApiError("invalid");
	}
	return url.origin;
}

function object(data: unknown): Record<string, unknown> {
	if (typeof data !== "object" || data === null || Array.isArray(data)) throw new ApiError("invalid");
	return data as Record<string, unknown>;
}

function ownerName(value: unknown): string {
	if (
		typeof value !== "string" ||
		value.trim() !== value ||
		!/^[a-z\d][a-z\d._-]{0,99}$/i.test(value) ||
		value.includes("..")
	) {
		throw new ApiError("invalid");
	}
	return value;
}

function repoName(value: unknown): string {
	if (
		typeof value !== "string" ||
		value.trim() !== value ||
		!/^[-.\w]{1,100}$/.test(value) ||
		value === "." ||
		value === "-" ||
		value.includes("..") ||
		/\.(?:git|wiki|atom|rss)$/i.test(value)
	) {
		throw new ApiError("invalid");
	}
	return value;
}

function fullName(value: unknown): string {
	if (typeof value !== "string") throw new ApiError("invalid");
	const [owner, repo, extra] = value.split("/");
	if (extra !== undefined) throw new ApiError("invalid");
	return `${ownerName(owner)}/${repoName(repo)}`;
}

function sameName(a: string, b: string): boolean {
	// Gitea looks up owner and repository by lowercase name. Keep server casing
	// in the result rather than accepting a renamed/transferred repository.
	return a.toLowerCase() === b.toLowerCase();
}

function text(value: unknown, limit: number): string {
	if (typeof value !== "string" || value.length > limit || value.includes("\0")) throw new ApiError("invalid");
	return value;
}

function safeWebsite(value: string): boolean {
	if (value === "") return true;
	if (!/^https?:\/\//i.test(value) || /[\s\\]/u.test(value)) return false;
	try {
		const url = new URL(value);
		return !url.username && !url.password;
	} catch {
		return false;
	}
}

function repoRecord(data: unknown, expected?: string) {
	const row = object(data);
	const name = fullName(row.full_name);
	if (
		(expected !== undefined && !sameName(name, expected)) ||
		typeof row.private !== "boolean" ||
		(row.internal !== undefined && typeof row.internal !== "boolean")
	) {
		throw new ApiError("invalid");
	}
	return { row, name };
}

function repoSummary(row: Record<string, unknown>, name: string): Repository {
	const website = text(row.website ?? "", 2048);
	return {
		name,
		public: false,
		description: text(row.description ?? "", 4096),
		website: safeWebsite(website) ? website : "",
	};
}

function timestamp(value: unknown): number {
	if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(value)) {
		throw new ApiError("invalid");
	}
	const time = Date.parse(value);
	if (!Number.isFinite(time)) throw new ApiError("invalid");
	return time;
}

function itemNumber(value: unknown): number {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new ApiError("invalid");
	return value;
}

function issueKind(row: Record<string, unknown>): boolean {
	if (row.pull_request == null) return false;
	object(row.pull_request);
	return true;
}

function issueRepository(row: Record<string, unknown>, expected: string): void {
	if (!sameName(fullName(object(row.repository).full_name), expected)) throw new ApiError("invalid");
}

function nonNegative(value: unknown): number | undefined {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function headerNumber(value: string | null): number | undefined {
	return value !== null && /^\d+$/.test(value) ? nonNegative(Number(value)) : undefined;
}

function retryTime(headers: Headers, now: number): number {
	const retry = headers.get("retry-after");
	const seconds = headerNumber(retry);
	const wait = seconds !== undefined ? now + seconds * 1000 : Date.parse(retry ?? "");
	const reset = (headerNumber(headers.get("x-ratelimit-reset")) ?? 0) * 1000;
	const deadline = Math.max(Number.isFinite(wait) ? wait : 0, reset);
	return deadline > now ? Math.min(deadline, now + DAY) : now + 60_000;
}

function httpError(status: number): ApiError {
	if (status === 401 || status === 403) return new ApiError("denied");
	if (status === 404 || status === 410) return new ApiError("missing");
	if (status === 409) return new ApiError("conflict");
	if (status === 400 || status === 422) return new ApiError("invalid");
	return new ApiError("failed");
}

async function json(response: Response): Promise<unknown> {
	const reader = response.body?.getReader();
	if (!reader) throw new ApiError("invalid");
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > MAX_BODY) throw new ApiError("invalid");
			chunks.push(value);
		}
		try {
			return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
		} catch {
			throw new ApiError("invalid");
		}
	} finally {
		// Do not wait for a custom stream's cancellation algorithm.
		void reader.cancel().catch(() => undefined);
		reader.releaseLock();
	}
}

type Request = { method: "POST" | "PATCH"; body: Record<string, unknown>; status: 200 | 201 | 202 };

export function validateCa(pem: string): string {
	if (typeof pem !== "string" || pem.length > 32_768) throw new ApiError("invalid");
	const cert = pem.trim();
	if (!/^-----BEGIN CERTIFICATE-----\r?\n(?:[A-Za-z0-9+/=]+\r?\n)+-----END CERTIFICATE-----$/.test(cert)) {
		throw new ApiError("invalid");
	}
	try {
		return new X509Certificate(cert).toString();
	} catch {
		throw new ApiError("invalid");
	}
}

// Opt-in trust on first use: a separate TLS-only connection retrieves the
// untrusted peer certificate. No HTTP, credentials or other application data
// are sent. The authenticated request then uses verified TLS with that pin.
export async function inspectCertificate(
	origin: string,
	signal?: AbortSignal,
): Promise<{ ca: string; fingerprint: string }> {
	const url = new URL(normalizeOrigin(origin));
	if (signal?.aborted) throw new ApiError("failed");
	return new Promise((resolve, reject) => {
		let socket: ReturnType<typeof tlsConnect>;
		try {
			socket = tlsConnect({
				host: url.hostname,
				port: url.port ? Number(url.port) : 443,
				servername: url.hostname,
				rejectUnauthorized: false,
			});
		} catch {
			reject(new ApiError("failed"));
			return;
		}
		const close = () => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", fail);
			socket.destroy();
		};
		const fail = () => {
			close();
			reject(new ApiError("failed"));
		};
		const timer = setTimeout(fail, 15_000);
		signal?.addEventListener("abort", fail, { once: true });
		socket.on("error", fail);
		socket.once("close", fail);
		socket.once("secureConnect", () => {
			try {
				const peer = socket.getPeerCertificate();
				if (!peer.raw || checkServerIdentity(url.hostname, peer)) throw new ApiError("invalid");
				const cert = new X509Certificate(peer.raw);
				const now = Date.now();
				if (!(Date.parse(cert.validFrom) <= now && now <= Date.parse(cert.validTo))) throw new ApiError("invalid");
				resolve({ ca: validateCa(cert.toString()), fingerprint: cert.fingerprint256 });
			} catch {
				reject(new ApiError("invalid"));
			} finally {
				close();
			}
		});
	});
}

// Native fetch does not expose a per-request trust store. The explicit-CA
// transport deliberately uses a direct, unpooled HTTPS connection and the
// default Node certificate chain and hostname checks, with only this anchor.
function withCa(ca: string): typeof fetch {
	const pin = new X509Certificate(ca).raw;
	return (input, init) =>
		new Promise<Response>((resolve, reject) => {
			if (typeof input !== "string") throw new ApiError("invalid");
			const headers = new Headers(init?.headers);
			headers.set("accept-encoding", "identity");
			const request = httpsRequest(
				input,
				{
					agent: false,
					ca,
					// Trust the captured server leaf even when issued by a local CA
					// whose chain is unavailable. Also require an exact DER match.
					allowPartialTrustChain: true,
					rejectUnauthorized: true,
					checkServerIdentity: (host, peer) =>
						checkServerIdentity(host, peer) ?? (pin.equals(peer.raw) ? undefined : new ApiError("invalid")),
					method: init?.method,
					headers: Object.fromEntries(headers),
					signal: init?.signal ?? undefined,
				},
				(incoming) => {
					try {
						const status = incoming.statusCode ?? 0;
						const headers = new Headers();
						for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
							headers.append(incoming.rawHeaders[i], incoming.rawHeaders[i + 1]);
						}
						const body = [204, 205, 304].includes(status)
							? null
							: (Readable.toWeb(incoming, {
									strategy: { highWaterMark: 64 * 1024, size: (chunk: Uint8Array) => chunk.byteLength },
									// Node's stream/web and lib.dom declarations differ for
									// BYOB readers; Response accepts the actual Web stream.
								}) as unknown as BodyInit);
						resolve(new Response(body, { status, headers }));
						if (!body) incoming.destroy();
					} catch {
						incoming.destroy();
						reject(new ApiError("failed"));
					}
				},
			);
			request.on("error", reject);
			request.end(typeof init?.body === "string" ? init.body : undefined);
		});
}

export class GiteaApi {
	readonly #origin: string;
	readonly #token: string;
	readonly #fetch: typeof fetch;
	readonly #retry = { authenticated: 0, anonymous: 0 };
	get rateUntil() {
		return this.#retry.authenticated;
	}

	constructor(origin: string, token: string, fetcher?: typeof fetch, ca?: string) {
		this.#origin = normalizeOrigin(origin);
		if (
			typeof token !== "string" ||
			token.trim() !== token ||
			!/^[!-~]{0,4096}$/.test(token) ||
			(ca !== undefined && fetcher !== undefined)
		) {
			throw new ApiError("invalid");
		}
		this.#token = token;
		this.#fetch = ca === undefined ? (fetcher ?? fetch) : withCa(validateCa(ca));
	}

	async #send(
		path: string,
		signal?: AbortSignal,
		auth = true,
		write?: Request,
	): Promise<{ data: unknown; total?: number }> {
		const url = new URL(`${PREFIX}${path}`, this.#origin);
		if (url.origin !== this.#origin || url.pathname + url.search !== PREFIX + path) throw new ApiError("invalid");
		const bucket = auth ? "authenticated" : "anonymous";
		if (auth && this.#token === "") throw new ApiError("denied");
		if (signal?.aborted) throw new ApiError("failed");
		if (this.#retry[bucket] > Date.now()) throw new ApiError("rate", this.#retry[bucket]);
		let response: Response | undefined;
		try {
			const timeout = AbortSignal.timeout(15_000);
			response = await this.#fetch(url.href, {
				method: write?.method ?? "GET",
				redirect: "error",
				credentials: "omit",
				cache: "no-store",
				headers: {
					Accept: "application/json",
					...(auth && { Authorization: `token ${this.#token}` }),
					...(write && { "Content-Type": "application/json" }),
				},
				...(write && { body: JSON.stringify(write.body) }),
				signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
			});
		} catch {
			throw new ApiError("failed");
		}
		try {
			if (response.redirected || (response.url !== "" && response.url !== url.href)) throw new ApiError("failed");
			const { status, headers } = response;
			const depleted = headerNumber(headers.get("x-ratelimit-remaining")) === 0;
			const retry = headers.has("retry-after");
			const limited = status === 429 || (status === 403 && (depleted || retry)) || (status === 503 && retry);
			if (limited || (response.ok && depleted)) {
				this.#retry[bucket] = Math.max(this.#retry[bucket], retryTime(headers, Date.now()));
			}
			if (limited) throw new ApiError("rate", this.#retry[bucket]);
			if (status !== (write?.status ?? 200) && !(write?.status === 202 && status === 201)) throw httpError(status);
			return { data: await json(response), total: headerNumber(headers.get("x-total-count")) };
		} catch (error) {
			if (error instanceof ApiError) throw error;
			throw new ApiError("failed");
		} finally {
			if (!response.body?.locked) void response.body?.cancel().catch(() => undefined);
		}
	}

	// Only projected data leaves this client. Refuse even a successful response
	// that echoes the credential into a field we would otherwise expose.
	#project<T>(result: T): T {
		const inspect = (value: unknown): void => {
			if (typeof value === "string" && value.includes(this.#token)) throw new ApiError("invalid");
			if (value !== null && typeof value === "object") Object.values(value).forEach(inspect);
		};
		inspect(result);
		return result;
	}

	async account(signal?: AbortSignal): Promise<string> {
		const { data } = await this.#send("/user", signal);
		return this.#project(ownerName(object(data).login));
	}

	async #pages(
		path: string,
		query: URLSearchParams,
		max: number,
		add: (data: unknown) => string | number,
		signal?: AbortSignal,
	): Promise<boolean> {
		const seen = new Set<string | number>();
		let partial = false;
		query.set("limit", String(LIMIT));
		for (let page = 1; page <= max; page++) {
			query.set("page", String(page));
			const { data, total } = await this.#send(`${path}?${query}`, signal);
			if (!Array.isArray(data) || data.length > LIMIT) throw new ApiError("invalid");
			const previous = seen.size;
			for (const row of data) {
				const key = add(row);
				if (seen.has(key)) partial = true;
				seen.add(key);
			}
			if (data.length === 0) return partial || (total !== undefined && total !== seen.size);
			if (total === seen.size) return partial;
			if (seen.size === previous || (total !== undefined && total < seen.size)) return true;
			// Gitea may clamp limit below the requested value. Without a total,
			// fetch until an empty page rather than stopping at a short page.
		}
		return true;
	}

	async discover(signal?: AbortSignal): Promise<Repository[]> {
		const repos = new Map<string, Repository>();
		const partial = await this.#pages(
			"/user/repos",
			new URLSearchParams(),
			DISCOVERY_PAGES,
			(data) => {
				const { row, name } = repoRecord(data);
				const key = name.toLowerCase();
				repos.set(key, repoSummary(row, name));
				return key;
			},
			signal,
		);
		// No anonymous verification for the picker; do not imply public access
		// or return a silently truncated list of repositories.
		if (partial) throw new ApiError("failed");
		return this.#project([...repos.values()].sort((a, b) => a.name.localeCompare(b.name)));
	}

	async #isPublic(name: string, signal?: AbortSignal): Promise<boolean> {
		const { data } = await this.#send(`/repos/${name}`, signal, false);
		const { row } = repoRecord(data, name);
		return row.private === false && row.internal === false;
	}

	async collect(name: string, now: number, signal?: AbortSignal): Promise<Collected> {
		const path = `/repos/${fullName(name)}`;
		if (!Number.isSafeInteger(now) || now < RECENT || now > 253_402_300_799_999) throw new ApiError("invalid");
		const since = now - RECENT;
		const { data } = await this.#send(path, signal);
		const { row, name: canonical } = repoRecord(data, name);
		const repo = repoSummary(row, canonical);
		const items = new Map<number, Collected["items"][number]>();
		// Both issue and PR units being explicitly disabled is distinct from a
		// 404 during collection, which must not mask lost repository access.
		const noItems = row.has_issues === false && row.has_pull_requests === false;
		const pagesIncomplete =
			noItems ||
			(await this.#pages(
				`${path}/issues`,
				new URLSearchParams({ state: "all", since: new Date(since).toISOString() }),
				ITEM_PAGES,
				(data) => {
					const item = object(data);
					issueRepository(item, canonical);
					const number = itemNumber(item.number);
					const updated = timestamp(item.updated_at);
					const created = timestamp(item.created_at);
					const pr = issueKind(item);
					const title = text(item.title, 4096);
					if (
						updated >= since &&
						updated <= now &&
						(!items.has(number) || updated > (items.get(number)?.updated ?? 0))
					) {
						items.set(number, { number, pr, title, created, updated });
					}
					return number;
				},
				signal,
			));
		const partial = pagesIncomplete || row.has_issues !== true || row.has_pull_requests !== true;
		if (row.private === false && row.internal === false) {
			try {
				repo.public = await this.#isPublic(canonical, signal);
			} catch {
				if (signal?.aborted) throw new ApiError("failed");
				// A failed anonymous check does not discard authenticated data.
			}
		}
		const checked = this.#project({
			repo,
			items: [...items.values()].sort((a, b) => b.updated - a.updated || b.number - a.number),
			stars: nonNegative(row.stars_count) ?? null,
			partial,
		});
		// Check complete fields for credential echoes before shortening the cached display text.
		return {
			...checked,
			items: checked.items.map((item) =>
				item.title.length > 280 ? { ...item, title: `${item.title.slice(0, 279).toWellFormed()}…` } : item,
			),
		};
	}

	async publicItem(name: string, number: number, pr: boolean, signal?: AbortSignal): Promise<boolean> {
		try {
			name = fullName(name);
			itemNumber(number);
			if (typeof pr !== "boolean" || !(await this.#isPublic(name, signal))) return false;
			// The single-issue API serves both kinds, checks the corresponding
			// unit's access, and returns a repository and PR marker for validation.
			const { data } = await this.#send(`/repos/${name}/issues/${number}`, signal, false);
			const row = object(data);
			issueRepository(row, name);
			return itemNumber(row.number) === number && issueKind(row) === pr;
		} catch {
			return false;
		}
	}

	async write(change: Write, signal?: AbortSignal): Promise<string> {
		const input = object(change);
		if (
			Object.keys(input).some(
				(key) =>
					![
						"kind",
						"owner",
						"name",
						"source",
						"description",
						"website",
						"expectedDescription",
						"expectedWebsite",
					].includes(key),
			)
		) {
			throw new ApiError("invalid");
		}
		const owner = ownerName(change.owner);
		const name = repoName(change.name);
		const target = `${owner}/${name}`;
		const description = change.description === undefined ? undefined : text(change.description, 2048);
		const website = change.website === undefined ? undefined : text(change.website, 2048);
		if (website !== undefined && !safeWebsite(website)) throw new ApiError("invalid");
		let path: string;
		let request: Request;
		switch (change.kind) {
			case "create": {
				if (
					change.source !== undefined ||
					website ||
					change.expectedDescription !== undefined ||
					change.expectedWebsite !== undefined
				)
					throw new ApiError("invalid");
				const login = await this.account(signal);
				path = sameName(owner, login) ? "/user/repos" : `/orgs/${owner}/repos`;
				request = { method: "POST", status: 201, body: { name, private: true, description } };
				break;
			}
			case "fork": {
				const source = fullName(change.source);
				if (
					description ||
					website ||
					change.expectedDescription !== undefined ||
					change.expectedWebsite !== undefined ||
					sameName(source, target)
				)
					throw new ApiError("invalid");
				const login = await this.account(signal);
				path = `/repos/${source}/forks`;
				request = {
					method: "POST",
					status: 202,
					body: { name, organization: sameName(owner, login) ? undefined : owner },
				};
				break;
			}
			case "edit": {
				if (
					change.source !== undefined ||
					(description === undefined && website === undefined) ||
					(description !== undefined && change.expectedDescription === undefined) ||
					(website !== undefined && change.expectedWebsite === undefined)
				)
					throw new ApiError("invalid");
				path = `/repos/${target}`;
				const current = repoSummary(repoRecord((await this.#send(path, signal)).data, target).row, target);
				if (
					(description !== undefined && current.description !== change.expectedDescription) ||
					(website !== undefined && current.website !== change.expectedWebsite)
				)
					throw new ApiError("conflict");
				request = { method: "PATCH", status: 200, body: { description, website } };
				break;
			}
			default:
				throw new ApiError("invalid");
		}
		const { data } = await this.#send(path, signal, true, request);
		const result = repoRecord(data, target);
		if (change.kind === "create" && result.row.private !== true) throw new ApiError("invalid");
		return this.#project(result.name);
	}
}
