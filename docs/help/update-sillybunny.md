---
description: Get SillyBunny's newest version from inside the program
---

SillyBunny updates itself through Git, and you can start the update from inside the program. An update brings new features and fixes. Don't worry about your data, as an update leaves it alone: your characters, chats, and settings stay where they are.

## Before You Start

We suggest backing up your data first, just to be safe. Please note that only an admin can update.

## Steps

1. Open **Customize ▸ Data & Security**.
2. Under **Updates & Restart**, select **Check for Updates**. **App Status** tells you whether an update is available.
3. Select **Update & Restart**.
4. Please wait for the server to start again, then reload the page.

> **Note:** The launcher also looks for updates each time you start SillyBunny with `./start.sh`, so you may never need these buttons.

## Troubleshooting

- If you see **Reinstall with the installer to get updates**, your copy has no Git data. Follow the link and install SillyBunny again.
- If you changed SillyBunny's program files, the update stops to protect your changes. Turn on **Auto-Stash Local Changes Before Pulling**, then try again.
- If you use Docker, get the newest image instead. Please note that the buttons don't update a Docker container.
- Keep in mind that the Android app updates in its own way. Open its own settings to update it.
