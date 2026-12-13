---
description: Save, switch, rename, and delete the API keys of a Source
---

You can save more than one API key for each Source. This is handy when you have a personal key and a shared one, or when you want to keep your spending on separate accounts. SillyBunny uses whichever key shows **Active**, and you can switch between your keys in two clicks.

## Before You Start

Open **Backend ▸ Connections**, then select the **Source** that your key belongs to. Each Source keeps its own list of keys.

## Steps

1. Next to the key box, select **Manage API keys**.
2. To save a key, select **Add Secret**. Type the key and, if you would like one, a label that helps you recognise it later.
3. To use a different key, open **Actions** on its row, then select **Select**.
4. To change a label, open **Actions**, then select **Rename**.
5. To remove a key, open **Actions**, then select **Delete**. You cannot undo this!

> **Note:** Never put a key in a chat message or in a character card. Anyone who gets your chat or your card can read it there, and can then spend your credits.

## Troubleshooting

- The key box looks empty after you save a key. Do not worry! SillyBunny hides your saved keys to keep them private.
- If **View Hidden API Keys** shows **Forbidden**, the server does not allow anyone to read keys back. To change this, set `allowKeysExposure: true` in `config.yaml`, then restart SillyBunny.
- A backup does not include your keys unless `allowKeysExposure` is `true`. Keep a copy of your keys somewhere safe.
