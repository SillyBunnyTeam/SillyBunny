---
description: Update & Restart shows an error and cannot update. How do I update?
---

**Update & Restart** only updates SillyBunny when it is safe to do so without any risk to your install. When the updater stops, it has usually found something that it doesn't want to overwrite. **App Status** can give you more information on the exact error.

## Possible Causes

| Message | Cause |
|---|---|
| **This folder is not a Git checkout** | You didn't install SillyBunny with our installer files or with Git |
| **Git is not available in this environment.** | Git isn't installed on the server |
| **Local changes are present** | Your local SillyBunny files are different from upstream |
| **This branch has diverged from upstream** | Your copy has commits that the official version doesn't have |

## Troubleshooting Steps

1. Open **Customize ▸ Data & Security**, then read the message under **App Status**.
2. For local changes, turn on **Auto-Stash Local Changes Before Pulling**, then select **Update & Restart** again. SillyBunny sets your changes aside, updates, and puts them back.
3. If Git is missing, install Git on the server, then start SillyBunny again.
4. If the folder isn't a Git checkout, please back up your data first. Then install SillyBunny again with the installer, and restore your backup. We only support installations from our installer files or from a Git checkout.
5. If the branch diverged, you'll need to repair it with Git outside SillyBunny. You're on your own here, as the right fix depends on what you changed. If you're stuck, feel free to ask us for help on our [Discord server](https://discord.gg/dXr2KtFrpC).

Please note that only a SillyBunny admin account can update SillyBunny. If you're not using an admin account, log in as one first.
