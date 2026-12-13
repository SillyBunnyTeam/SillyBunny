---
description: Download a copy of all your data, and restore it when you need to
---

A *backup* is a ZIP file with your characters, chats, conversations, and settings. We recommend making one before every update.

## Steps

To make a backup:

1. Open **Customize ▸ Data & Security**.
2. Select **Download Backup**. Your browser will save a ZIP file.

To restore a backup:

1. Open **Customize ▸ Data & Security**.
2. Under **Import & Restore**, select **Import Backup ZIP**.
3. Choose your ZIP file. SillyBunny will replace any files that have the same name, then reload the page.

To save or restore only your settings, select **Settings Snapshots**.

> **Note:** A backup does not include your API keys. You will see **Secrets Not Included** when you download it.

## Troubleshooting

- If you see **Full data backup is disabled**, the server does not allow backups. Set `backups.allowFullDataBackup` to `true` in `config.yaml`.
- To restore a single chat, open **Chat History**, open **Menu**, then select **Backups**. SillyBunny makes chat backups automatically.
