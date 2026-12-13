---
description: Download a copy of all your data, and restore a copy when you need it
---

A backup is a ZIP file with your characters, chats, conversations and settings. Make one before an update.

## Steps

To make a backup:

1. Open **Customize ▸ Data & Security**.
2. Select **Download Backup**. Your browser saves a ZIP file.

To restore a backup:

1. Open **Customize ▸ Data & Security**.
2. Under **Import & Restore**, select **Import Backup ZIP**.
3. Choose the ZIP file. SillyBunny replaces the files that have the same name, then loads the page again.

To save or restore only your settings, select **Settings Snapshots**.

> **Note:** A backup does not include your API keys. You see **Secrets Not Included** when you download it.

## If It Does Not Work

- If you see **Full data backup is disabled**, the server does not permit backups. Set `backups.allowFullDataBackup` to `true` in `config.yaml`.
- To restore one chat, open **Chat History**, open **Menu**, then select **Backups**. SillyBunny makes chat backups automatically.
