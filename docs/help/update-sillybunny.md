---
description: Get SillyBunny's newest version from inside the program
---

SillyBunny automatically updates itself through Git, and you can start the update process from inside the program. An update will typically bring new features and fixes. Don't worry about your data, as an update should not affect it: this includes your characters, chats, and settings.

## Before You Start

We suggest backing up your data first, just to be safe. Please note that only an admin account can update.

## Steps

1. Open **Customize ▸ Server**.
2. Under **Updates & Restart**, select **Check for Updates**. **App Status** tells you whether an update is available.
3. Select **Update & Restart**.
4. Please wait for the server to start again, then reload the page.

> **Note:** The launcher also looks for updates each time you start SillyBunny with `./start.sh`, so you may never need to use these buttons. While SillyBunny runs, it also checks for updates once per day and sends you a notification whenever there's a new update. If you'd rather not be informed about new updates, turn off **Check for updates daily**.

## Troubleshooting

- If you see **Reinstall with the installer to get updates**, your copy has no Git data. Follow the link and install SillyBunny again.
- If you changed SillyBunny's program files, the update stops to protect your changes. Turn on **Auto-Stash Local Changes Before Pulling**, then try again.
- If you use Docker, get the newest image instead. Please note that the buttons don't update a Docker container.
- Keep in mind that the Android app updates in its own way. Open its own settings to update it.
