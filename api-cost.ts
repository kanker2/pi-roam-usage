// Local change: what all stored sessions would have cost at API list prices. It reads each session worker's
// `pi.usage` documents read-only. This is Pi Roam's internal storage: after an update that changes it, the
// block disappears.

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface ApiCost {
	readonly total: number;
	/** Percent of prompt tokens read from cache. */
	readonly cached: number;
	readonly models: { name: string; cost: number }[];
}

let last: { readonly at: number; readonly dataDir: string; readonly cost: ApiCost } | undefined;

/** Read at most once a minute: each session a person opens asks, and the read blocks the server. */
export function readApiCost(dataDir: string): ApiCost {
	if (last?.dataDir !== dataDir || Date.now() - last.at >= 60_000) {
		last = { at: Date.now(), dataDir, cost: sumApiCost(dataDir) };
	}
	return last.cost;
}

function sumApiCost(dataDir: string): ApiCost {
	const models = new Map<string, number>();
	let read = 0;
	let prompt = 0;
	const workers = join(dataDir, "workers");
	for (const session of readdirSync(workers)) {
		let db: DatabaseSync | undefined;
		try {
			db = new DatabaseSync(join(workers, session, "store.sqlite"), { readOnly: true });
			const rows = db
				.prepare(
					`select r.content, max(r.seq) from chord_documents d join chord_revisions r on r.document_id = d.id
					where d.kind = 'pi.usage' and r.kind = 'base' group by d.id`,
				)
				.all();
			for (const row of rows) {
				const ledger = JSON.parse(row.content as string);
				for (const bucket of [ledger.models, ledger.tools]) {
					for (const [key, u] of Object.entries<any>(bucket)) {
						const name = key.slice(key.lastIndexOf("/") + 1);
						models.set(name, (models.get(name) ?? 0) + u.cost.total);
						read += u.cacheRead;
						prompt += u.input + u.cacheRead + u.cacheWrite;
					}
				}
			}
		} catch {
			// A store that cannot be read is left out.
		} finally {
			db?.close();
		}
	}
	const list = [...models].map(([name, cost]) => ({ name, cost })).sort((a, b) => b.cost - a.cost);
	return {
		total: list.reduce((sum, each) => sum + each.cost, 0),
		cached: prompt > 0 ? Math.round((read / prompt) * 100) : 0,
		models: list.filter((each) => each.cost >= 0.01),
	};
}
