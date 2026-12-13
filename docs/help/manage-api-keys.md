---
description: Save, switch, rename, and delete the API keys of a Source
---

You can save more than one API key for each Source. SillyBunny will use the key that shows **Active**.

## Before You Start

Open **Backend ▸ Connections**, then select the **Source** that your key belongs to.

## Steps

1. Next to the key box, select **Manage API keys**.
2. To save a key, select **Add Secret**. Type the key and, if you would like one, a label.
3. To use a different key, open **Actions** on its row, then select **Select**.
4. To change a label, open **Actions**, then select **Rename**.
5. To remove a key, open **Actions**, then select **Delete**. You cannot undo this.

> **Note:** Never put a key in a chat message or in a character card. Other people can read it there!

## Troubleshooting

- The key box is empty after you save a key. This is expected, because SillyBunny hides your saved keys.
- If **View Hidden API Keys** shows **Forbidden**, the server does not allow it. Set `allowKeysExposure: true` in `config.yaml`, then restart SillyBunny.
- A backup will not include your keys unless `allowKeysExposure` is `true`.
