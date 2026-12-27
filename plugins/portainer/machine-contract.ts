import { editor, type IdOf, int, lit, method, obj, Server, str, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import type { EndpointId } from "./contract.ts";
import { portainerPlugin } from "./plugin.ts";

// Release hold. Change only after separate real Docker wire, process-reaping and native permissions gates.
// This is not a setting, environment override, or an activation switch available to agents.
export const PORTAINER_MACHINE_RELEASED: boolean = false;

export const MachineSelection = obj({
	source: str<EndpointId>({ min: 1, max: 200 }),
	environment: int({ min: 1, max: 2147483647 }),
	container: str({ min: 64, max: 64 }),
	verifiedHttp1: lit(true),
});
export const MachineReview = obj({
	review: str({ min: 32, max: 32 }),
	instance: str({ max: 128 }),
	engine: str({ max: 128 }),
	workload: str({ max: 128 }),
	image: str({ max: 71 }),
	user: str({ max: 21 }),
});

export const MachineMakeInput = obj({ review: str({ min: 32, max: 32 }) });
export const ContainerMachine = portainerPlugin.thing("machine", {
	implements: Machine,
	version: 1,
	make: { atLeast: editor, for: "people" },
	input: MachineMakeInput,
	ticks: {},
});
export type ContainerMachineId = IdOf<typeof ContainerMachine>;

// Visible to a person opening the Make form. The operation itself checks both grants before using any key.
export const MachineDraft = portainerPlugin.remote("machine-draft", {
	version: 1,
	params: { workspace: str<WorkspaceId>({ min: 1, max: 200 }) },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: { review: method(MachineSelection, MachineReview) },
});
