# Diagnose slow turns and host load

When a turn feels slow, compare its timing with nearby turns. Check Pi host metrics separately to see whether resource pressure coincides with the delay.

## Locate the turn

Inspect `api("rcarmo__powertoys")` in Code Mode. Use `rcarmo__powertoys__timing__read({ limit: 5 })` for recent main conversation turns. For a subagent, take a `key` from `conversations` and pass it as `conversation` in another read. Stay within this session.

Compare `durationMs`, `status`, `modelCalls`, `toolCalls` and `subagentRuns`. A missing duration is unknown. Omit prompts from shared reports. `rcarmo__powertoys__timing__open({ conversation })` shows the waterfall for closer inspection. **Send to Agent** targets the pane’s conversation even if the chart shows a different one. `rcarmo__powertoys__timing__close({})` requests closure.

## Check the Pi host

Call `rcarmo__powertoys__system_metrics({})` for a live sample. Compare CPU, memory pressure, I/O and event loop delay over the affected period when possible. A later sample cannot establish what caused a past delay. The host can differ from the project’s machine.

The System sidebar is for owners. Personal preview options, model filters and horizontal terminal tabs have no agent controls. Filtering a model picker does not change model permissions.

## Composer dictation

Only a person can turn on **Enable voice dictation** in **Your preferences → PowerToys** and press **Dictate** in their composer. It is off by default. There is no agent tool or Pi-hosted recognition service. The browser may send audio to its speech service; only final text enters the draft, and the person still has to send it. The recognition adapter is internal to the web facet.
