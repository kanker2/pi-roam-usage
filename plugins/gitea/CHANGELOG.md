# Changelog

## [0.1.0] - 2026-12-27

- Add an owner-only session pane and repository picker for a configured Gitea instance. Store its access token using Pi Secrets and offer optional certificate pinning through **Allow self-signed TLS**.
- Show recent issues and pull requests with links to Gitea. Refresh manually or on an hourly schedule and leave gaps in daily charts where no sample exists.
- Create private repositories, fork repositories and edit descriptions or websites after reviewing the target and confirming the change.
- Let agents request pane open or close without access to tracker data. Share a reviewed issue or pull request URL only after a public visibility check.
