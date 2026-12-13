---
description: Update & Restart shows an error and does not update. How do I update?
---

**Update & Restart** only updates when it can do so without any risk to your install. When it stops, it has found something that it does not want to overwrite. **App Status** tells you what.

## Possible Causes

| Message | Cause |
|---|---|
| **This folder is not a Git checkout** | You did not install this copy with the installer or with Git |
| **Git is not available in this environment.** | The server has no Git |
| **Local changes are present** | Someone changed files of the program on your server |
| **This branch has diverged from upstream** | Your copy has commits that the official version does not have |

## Troubleshooting Steps

1. Open **Customize ▸ Data & Security**, then read the message under **App Status**.
2. For local changes, turn on **Auto-Stash Local Changes Before Pulling**, then select **Update & Restart** again. SillyBunny sets your changes aside, updates, and puts them back.
3. If Git is missing, install Git on the server, then start SillyBunny again.
4. If the folder is not a Git checkout, back up your data first. Then install SillyBunny again with the installer, and restore your backup.
5. If the branch diverged, repair it with Git outside SillyBunny.

Only an admin can update. If you are not an admin, log in as one first.

For more detail, read the [SillyTavern updating page](https://docs.sillytavern.app/installation/updating/).
