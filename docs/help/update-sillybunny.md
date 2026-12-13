---
description: Get the newest version of SillyBunny from inside the program
---

SillyBunny updates itself through Git. You start the update from the program.

## Before You Start

Back up your data. Only an admin can update.

## Steps

1. Open **Customize ▸ Data & Security**.
2. Under **Updates & Restart**, select **Check for Updates**. **App Status** shows whether an update is available.
3. Select **Update & Restart**.
4. Wait for the server to start again, then load the page again.

> **Note:** The launcher also looks for updates each time you start SillyBunny with `./start.sh`.

## If It Does Not Work

- If you see **Reinstall with the installer to get updates**, your copy has no Git data. Follow the link and install again.
- If you changed files of the program, the update can stop. Turn on **Auto-Stash Local Changes Before Pulling**, then try again.
- If you use Docker, get the newest image. The buttons do not update a Docker container.
