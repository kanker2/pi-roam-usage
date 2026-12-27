import {
	arr,
	bool,
	int,
	lit,
	method,
	nul,
	obj,
	opt,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { giteaPlugin } from "./plugin.ts";

export const DAY = 86_400_000;
export const LIMIT = 30;
const hour = int({ min: 0, max: 23 });
const settingsFields = { repos: arr(str({ max: 201 }), { max: LIMIT }), enabled: bool(), start: hour, end: hour };
const settings = obj(settingsFields);
const binding = str({ max: 64 });
export type Settings = Static<typeof settings>;
const item = obj({ number: int(), pr: bool(), title: str(), updated: int(), created: int() });
export type Item = Static<typeof item>;
const sample = union([int(), nul()]);
const daily = obj({ day: int(), stars: sample, observed: bool(), issues: sample, pulls: sample });
export type Daily = Static<typeof daily>;
const repo = obj({
	name: str(),
	at: int(),
	active: int(),
	items: arr(item),
	days: arr(daily),
	partial: bool(),
	clipped: bool(),
	public: opt(bool()),
	description: str(),
	website: str(),
});
export type Repo = Static<typeof repo>;
const snapshot = obj({
	settings,
	settingsRevision: int({ min: 0 }),
	zone: str(),
	last: int(),
	busy: bool(),
	failed: arr(str()),
	rows: arr(repo),
	origin: str(),
	account: str(),
	binding: str(),
	rateUntil: int(),
	customCa: bool(),
});
export type Snapshot = Static<typeof snapshot>;
export const Tracker = giteaPlugin.remote("tracker", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { snapshot },
	methods: {
		connect: method(
			obj({ origin: str({ max: 300 }), token: str({ min: 1, max: 4096 }), binding, allowInsecureTls: bool() }),
			bool(),
		),
		disconnect: method(obj({ binding }), bool()),
		write: method(
			obj({
				binding: str({ max: 64 }),
				kind: union([lit("create"), lit("fork"), lit("edit")]),
				owner: str({ min: 1, max: 100 }),
				name: str({ min: 1, max: 100 }),
				source: opt(str({ max: 201 })),
				description: opt(str({ max: 255 })),
				website: opt(str({ max: 2048 })),
				expectedDescription: opt(str({ max: 2048 })),
				expectedWebsite: opt(str({ max: 2048 })),
			}),
			str(),
		),
		checkPublic: method(
			obj({ binding: str({ max: 64 }), repo: str({ max: 201 }), number: int({ min: 1 }), pr: bool() }),
			bool(),
		),
		discover: method(obj({ force: bool() }), arr(str())),
		configure: method(obj({ ...settingsFields, binding, revision: int({ min: 0 }) }), bool()),
		refresh: method(obj({}), bool()),
	},
});

// A live request, not layout state. An old request must not close a tab reopened later.
export const GiteaPaneCloseEvent = obj({});
export const GiteaPaneClose = giteaPlugin.remote("pane-close", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	events: { requested: GiteaPaneCloseEvent },
	ticks: { read: { gives: ["requested"] } },
});

export function recent(rows: readonly Repo[], now: number) {
	return rows
		.filter((row) => row.active >= now - DAY)
		.sort((a, b) => b.active - a.active)
		.map((row) => ({
			...row,
			items: row.items.filter((item) => item.updated >= now - DAY).sort((a, b) => b.updated - a.updated),
		}));
}
