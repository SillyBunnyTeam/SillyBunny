---
description: Download a copy of all your data and optionally restore it when you need to
---

A SillyBunny *backup* is a ZIP file with your characters, chats, conversations, and settings. This includes all your personal content, so please protect it! We recommend making a backup before every update, and before you move SillyBunny to another computer. Don't worry about missing something, as the backup tool functions as an all-in-one and covers everything.

## Steps

To make a backup:

1. Open **Customize ▸ Data**.
2. Select **Download Backup**. Your browser saves a ZIP file with your data. We suggest keeping it somewhere safe, away from the SillyBunny folder. An external drive is ideal for this.

To restore a backup:

1. Open **Customize ▸ Data**.
2. Under **Import & Restore**, select **Import Backup ZIP**.
3. Choose your ZIP file. Be mindful that SillyBunny replaces any files that have the same name, then reloads the page.

If you only want to save or restore your settings, select **Settings Snapshots**. A snapshot can be useful if you'd like to undo a round of experiments with your settings.

> **Note:** Please note that a backup intentionally doesn't include your API keys for security reasons. You'll see **Secrets Not Included** when you download it. Keep a separate copy of your keys, or have a way to restore them after restoring a backup.

## Troubleshooting

- If you see **Full data backup is disabled**, the current server configuration doesn't allow backups. Set `backups.allowFullDataBackup` to `true` in `config.yaml`.
- If you only need to restore one chat, open **Chat History**, open **Menu**, then select **Backups**. SillyBunny makes chat backups automatically while you chat, and you can restore on an individual basis here.
- If you see **Your backups could not be saved**, SillyBunny can't write its automatic backups. Check that your server has free disk space, and that it can write to its backups folder.
