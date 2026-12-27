import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { DictationButton } from "./dictation-button.tsx";
import { messages } from "./messages.ts";
import { voicePlugin } from "./plugin.ts";

export default defineFacet((_host, self) => {
	composerPart(self, { slot: "controls", part: voicePlugin.id("dictate"), component: DictationButton });
	self.contribute(Translations, messages.translations);
});
