# Gitea Tracker

Choose **+ → Gitea Tracker** in a session to see recent issues, pull requests and daily activity on a self-hosted Gitea instance. Pi owners can track repositories and review repository changes before sending them to Gitea.

[![Recent issues and pull requests grouped by repository alongside daily star samples.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/gitea-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/gitea-pane.png)

## Connect and choose repositories

1. Open **Your preferences → Gitea Tracker** as a Pi owner.
2. Enter the **HTTPS origin**, such as `https://git.example.com` or `https://gitea.local`. Use the server origin without a repository path. **Allow self-signed TLS** is unchecked by default. Enable it only if you trust the origin and the network used for the initial connection. On **Connect**, the Pi accepts and pins the certificate presented for that origin before sending the token. The certificate must match the hostname, and later requests must match the pin. After certificate rotation, reconnect to pin the replacement. For a server that issues short-lived certificates, configure the Pi server to trust its issuing CA and leave the checkbox off.
3. Enter a Gitea personal access token in **Access token** and choose **Connect**. The tracker stores it on the Pi server using Pi Secrets. For tracking, use `read:user`, `read:repository` and `read:issue`. Forking and editing need `write:repository`. Personal repository creation needs `write:user` and `write:repository`; organisation repository creation needs `write:organization`. The account also needs permission for the operation.
4. Search **Available repositories** by owner or name and move your selection to **Tracked repositories**. The list comes from the connected Gitea account. You can track up to 30 repositories.

Pi owners share the connection, selection and refresh schedule. Confirming a reconnect or disconnect clears the selection, schedule and cached activity. Other session viewers cannot read the tracker data.

## Read recent activity

The pane groups issues and pull requests updated in the past 24 hours by repository, including closed items. Follow a repository name or item title to open it on Gitea. The 30-day charts show daily star samples and counts of issues and pull requests created on each UTC day when collection is complete. Missing samples and incomplete days appear as gaps.

Use **Refresh now** to check tracked repositories immediately or set **Refresh hourly**, **From** and **Until** in preferences. The schedule uses the Pi server’s time zone. The end hour is excluded; equal hours run all day. When a refresh fails, the pane marks any retained results as stale. If the server rate-limits the tracker, wait until the indicated time before refreshing again.

A refresh reads at most 20 pages of issues and pull requests per repository for the previous 30 days. The recent list keeps up to 300 items per repository; a notice identifies a clipped list.

## Create, fork or edit a repository

- **Create repository** creates a private repository with an optional description.
- **Fork repository** requests a fork of a tracked repository under the chosen owner and name.
- **Edit repository metadata** changes the description or website of a tracked repository. It does not change repository visibility.

Choose **Review changes** and check the instance, owner or organisation, target repository and proposed changes before confirming. Gitea applies the connected account’s permissions. Before editing, the tracker checks that the fields still match the draft. Gitea does not offer a conditional metadata update, so an external edit can still occur between the check and the write. If a write fails or its result is uncertain, check the target in Gitea before trying again.

## Share a public issue or pull request

On a visible row, choose **Send to Agent** and review the URL. You need Send permission in the pane’s conversation. Sharing requires a public observation on this server run less than an hour ago. When you submit, the tracker checks the repository and item again without the token. If the check fails, it sends nothing. The snapshot contains only the reviewed URL.

Agents can request that the pane open or close in their session. The tools do not read tracker data, refresh Gitea or make repository changes.

## API compatibility

The tracker calls the Gitea REST API v1 to verify the account, list repositories, read repository metadata and issues (including pull requests), create private repositories, fork to a named destination and edit repository metadata. The routes and schemas were checked against the tagged OpenAPI specs for [Gitea 1.22.0](https://raw.githubusercontent.com/go-gitea/gitea/v1.22.0/templates/swagger/v1_json.tmpl) and [1.25.0](https://raw.githubusercontent.com/go-gitea/gitea/v1.25.0/templates/swagger/v1_json.tmpl). An unauthenticated version request verified HTTPS against Gitea 1.26.1 on a LAN instance. Authenticated reads and writes are covered by fixtures; no minimum server release has been verified end to end.

Neither `tea` nor `gh` is required. [`tea` v0.16.0](https://gitea.com/gitea/tea/releases/tag/v0.16.0) can [list repositories](https://gitea.com/gitea/tea/raw/tag/v0.16.0/cmd/repos/list.go) in machine-readable form, but its [fork command](https://gitea.com/gitea/tea/raw/tag/v0.16.0/cmd/repos/fork.go) does not take a destination name. Its create, fork and edit commands fetch topics after the write and print human-readable repository details. REST lets the tracker validate the write response directly and use the credential from Pi Secrets without a second login store.

## Credits

The plugin draws on the [oddship Gitea connector](https://github.com/oddship/pi-roam-plugins/tree/9b14139aee3cf1dee2bec2205ea8aca42a196f1c/plugins/oddship.gitea), released under the MIT licence. See `THIRD-PARTY-NOTICES.md` for the upstream licence text.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.gitea
```
