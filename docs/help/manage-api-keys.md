---
description: Manage, save, switch, rename, or delete a Source's API keys
---

You can save more than one API key for each Source. This can be useful if you have a personal key and a shared one, or if you'd like to keep your spending on separate accounts. SillyBunny uses whichever key shows **Active**, and you can switch between your keys in two clicks.

## Before You Start

Open **Backend ▸ Connections**, then select the **Source** that your key belongs to. Note that each Source keeps its own list of keys.

## Steps

1. Next to the key box, select **Manage API keys**.
2. To save a key, select **Add Secret**. Type the key and, if you'd like one, a label that helps you recognise it later.
3. To use a different key, open **Actions** on its row, then select **Select**.
4. To change a label, open **Actions**, then select **Rename**.
5. To remove a key, open **Actions**, then select **Delete**. Be careful, as you can't undo this!

> **Note:** Please never put a key in a chat message or in a character card. Anyone who gains access to your chat or your card can read it there, and can then spend your credits. It's for this reason that we recommend setting a spending limit on each key, so a malicious user cannot drain your bank account.

## Troubleshooting

- If the key box looks empty after you save a key, don't worry! SillyBunny hides your saved keys to keep them private.
- If **View Hidden API Keys** shows **Forbidden**, the server doesn't allow anyone to read keys back. If you'd like to change this, set `allowKeysExposure: true` in `config.yaml`, then restart SillyBunny.
- Please note that a backup doesn't include your keys unless `allowKeysExposure` is `true`. Keep a copy of your keys somewhere safe.
