// Scenario for pi-plugin-try: the sidebar, the session pane and the preference section.
// The empty Pi has no quota account, so these are the states without one.
export default async ({ b, phone, step, shot, press }: any) => {
	const command = async (name: string) => {
		await b.evaluate(`document.body.dispatchEvent(new KeyboardEvent("keydown",
			{ key: "k", code: "KeyK", ctrlKey: true, bubbles: true, cancelable: true }))`);
		await b.wait(`document.querySelector("[role=dialog] input")`);
		await b.type("[role=dialog] input", name);
		await b.wait(`[...document.querySelectorAll("[role=option]")].some((each) => each.innerText.includes(${JSON.stringify(name)}))`);
		await b.enter();
	};
	await step("open the sidebar", async () => {
		// A reload reads the reply now: the running page asks again only after about a minute.
		await b.reload();
		if (phone) await press("Projects and sessions");
		// The footer gauge and its list show only with an account or a model reading.
		await b.wait(`document.querySelector("[data-subscriptions-foot-gauge]")?.checkVisibility()`);
		await b.settled("[data-subscriptions-foot-gauge]");
		await shot("sidebar");
		await b.click("[data-subscriptions-foot-gauge]");
		await b.settled("[data-subscriptions-popover]");
		await shot("sidebar-popover");
		await b.escape();
		await b.wait(`!document.querySelector("[data-subscriptions-popover]")`);
		if (phone) {
			await b.escape();
			await b.wait(`!document.querySelector("[data-subscriptions-foot-gauge]")?.checkVisibility()`);
		}
	});
	await step("open the session pane", async () => {
		await command("Open model usage pane");
		await b.wait(`document.querySelector("[data-subscriptions-pane]")?.checkVisibility()`);
		await b.settled("[data-subscriptions-pane]");
		await shot("pane");
	});
	await step("open the preference section", async () => {
		await command("Open model usage settings…");
		await b.wait(`document.querySelector("[data-subscriptions-settings]")?.checkVisibility()`);
		await b.settled("[data-subscriptions-settings]");
		await shot("preferences");
	});
};
