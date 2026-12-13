---
description: Download a copy of all your data, and restore it when you need to
---

A *backup* is a ZIP file with your characters, chats, conversations, and settings. Hours of stories live in that data, so protect it! We recommend making a backup before every update, and before you move SillyBunny to another computer. One download covers everything.

## Steps

To make a backup:

1. Open **Customize ▸ Data & Security**.
2. Select **Download Backup**. Your browser saves a ZIP file. Keep it somewhere safe, away from the SillyBunny folder.

To restore a backup:

1. Open **Customize ▸ Data & Security**.
2. Under **Import & Restore**, select **Import Backup ZIP**.
3. Choose your ZIP file. SillyBunny replaces any files that have the same name, then reloads the page.

To save or restore only your settings, select **Settings Snapshots**. A snapshot is a quick way to undo a round of experiments with your settings.

> **Note:** A backup does not include your API keys. You see **Secrets Not Included** when you download it. Keep a separate copy of your keys.

## Troubleshooting

- If you see **Full data backup is disabled**, the server does not allow backups. Set `backups.allowFullDataBackup` to `true` in `config.yaml`.
- To restore a single chat, open **Chat History**, open **Menu**, then select **Backups**. SillyBunny makes chat backups automatically while you chat.
