---
description: Download a copy of all your data, and restore it when you need to
---

A *backup* is a ZIP file with your characters, chats, conversations, and settings. Hours of stories live in that data, so please protect it! We recommend making a backup before every update, and before you move SillyBunny to another computer. Don't worry about missing something, as one download covers everything.

## Steps

To make a backup:

1. Open **Customize ▸ Data & Security**.
2. Select **Download Backup**. Your browser saves a ZIP file. We suggest keeping it somewhere safe, away from the SillyBunny folder.

To restore a backup:

1. Open **Customize ▸ Data & Security**.
2. Under **Import & Restore**, select **Import Backup ZIP**.
3. Choose your ZIP file. Be mindful that SillyBunny replaces any files that have the same name, then reloads the page.

If you only want to save or restore your settings, select **Settings Snapshots**. A snapshot can be useful if you'd like to undo a round of experiments with your settings.

> **Note:** Please note that a backup doesn't include your API keys. You'll see **Secrets Not Included** when you download it. Keep a separate copy of your keys.

## Troubleshooting

- If you see **Full data backup is disabled**, the server doesn't allow backups. Set `backups.allowFullDataBackup` to `true` in `config.yaml`.
- If you only need one chat back, open **Chat History**, open **Menu**, then select **Backups**. SillyBunny makes chat backups automatically while you chat.
