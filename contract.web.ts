// Session pane identity and browser-page state for `model-provider.usage`.

import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { plugin } from "@earendil-works/pi-roam/v1/web";

const subscriptionsWeb = plugin("model-provider.usage");

/** The session-area Subscriptions split/tab pane (`~side/model-provider.usage.pane`). */
export const SubscriptionsPane = subscriptionsWeb.sidePart<undefined>("pane");

/** A manual choice, keyed by provider account and shared by the dock and session pane. */
export const SubscriptionAccountOpenSlot = subscriptionsWeb.pageSlot<boolean | undefined>("account-open", {
	initial: undefined,
});

/** The sidebar's initial featured account, keyed by scope. `null` means it first showed an unmetered provider. */
export const SubscriptionRailDefaultSlot = subscriptionsWeb.pageSlot<ProviderId | null | undefined>("rail-default", {
	initial: undefined,
});
