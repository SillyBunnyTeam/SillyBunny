---
description: Update & Restart shows an error and does not update. How do I update?
---

**Update & Restart** will only update when it is safe to do so. When it stops, **App Status** shows you the cause.

## Possible Causes

| Message | Cause |
|---|---|
| **This folder is not a Git checkout** | You did not install this copy with the installer or with Git |
| **Git is not available in this environment.** | The server has no Git |
| **Local changes are present** | Files of the program changed on your server |
| **This branch has diverged from upstream** | Your copy has commits that the official version does not have |

## Troubleshooting Steps

1. Open **Customize ▸ Data & Security**, then read the message under **App Status**.
2. For local changes, turn on **Auto-Stash Local Changes Before Pulling**, then select **Update & Restart** again.
3. If Git is missing, install Git on the server, then start SillyBunny again.
4. If the folder is not a Git checkout, back up your data first. Then install SillyBunny again with the installer.
5. If the branch diverged, repair it with Git outside SillyBunny.

Only an admin can update. If you are not an admin, log in as one first.

For more, read the [SillyTavern updating page](https://docs.sillytavern.app/installation/updating/).
