# Update from the original

The branch `upstream-plugin` holds the unchanged plugin folder. The branches `dev` and `main` hold our changes.

1. Clone `rcarmo/pi-roam-plugins`, check out the new commit and review it: this plugin reads provider credentials.
2. Build the folder: `build-subscriptions.sh <that clone> /tmp/new` (in [pi-roam-setup](https://github.com/kanker2/pi-roam-setup/tree/main/.agents/skills/install-pi-roam-plugins)).
3. On `upstream-plugin`, replace all files with the contents of `/tmp/new`, and commit with the upstream commit id.
4. On a branch from `dev`, run `git merge upstream-plugin` and test. Merge it into `dev`, and push `upstream-plugin` and `dev`.
