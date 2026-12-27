# Voice dictation

Dictate into a conversation draft with the microphone beside Send or Stop. Pi Roam inserts final words at the caret. You decide when to send the message.

[![The active microphone next to Send in a conversation composer with a sample draft.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/voice-composer.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/voice-composer.png)

## Dictate a draft

1. Place the caret where you want the words to go, then press **Dictate**. Allow microphone access if your browser asks.
2. Speak in the language of your Pi Roam interface, or your browser's language if no interface language is set. Only final results go into the draft. They use the composer's normal spacing, selection and undo behaviour.
3. Press **Dictate** again to stop. Words already inserted stay in the draft; pending words are discarded. Changing the draft yourself, sending it, or leaving the conversation also stops dictation. The microphone does not start again unless you press it.

If your browser does not support speech recognition, use your device's keyboard dictation. A browser with speech recognition may still require HTTPS or localhost, permission and a connection to its speech service. On phones, if other plugins move **Dictate** into **More**, closing that menu ends dictation. Use an inline microphone on a wider screen or your device's keyboard dictation.

## Where audio goes

Your browser may send audio to its own speech service. The plugin does not send audio to Pi Roam and has no Pi-hosted recognition service. Final text becomes part of the ordinary draft.

The Web Speech API approach is adapted from [Pepijn Senders' Voice plugin](https://github.com/PepijnSenders/pi-roam-plugins/tree/9fe38debd781c480f26e82edeb9c0afe678f204c/voice) (MIT).

Use Pi Roam 1.12 or later for the composer controls slot.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.voice
```
