import { join } from "node:path";
import { testBrowser } from "../../../shared/test/test-browser.ts";

export async function saveSnapshot(view: "pane" | "details", width: number, scheme: "light" | "dark") {
	const dir = process.env.GITEA_SCREENSHOTS;
	if (dir) await testBrowser().screenshot(join(dir, `gitea-${view}-${width}-${scheme}.png`));
}
