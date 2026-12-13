---
description: Save, switch, rename and delete the API keys of a Source
---

You can save more than one API key for each Source. SillyBunny uses the key that shows **Active**.

## Before You Start

Open **Backend ▸ Connections** and select the **Source** that the key belongs to.

## Steps

1. Next to the key box, select **Manage API keys**.
2. To save a key, select **Add Secret**. Type the key and, if you want, a label.
3. To use a different key, open **Actions** on its row, then select **Select**.
4. To change a label, open **Actions**, then select **Rename**.
5. To remove a key, open **Actions**, then select **Delete**. You cannot undo this.

> **Note:** Do not put a key in a chat message or in a character card. Other people can read it there.

## If It Does Not Work

- The key box is empty after you save a key. This is correct. SillyBunny hides saved keys.
- If **View Hidden API Keys** shows **Forbidden**, the server does not permit it. Set `allowKeysExposure: true` in `config.yaml`, then restart SillyBunny.
- A backup does not include your keys unless `allowKeysExposure` is `true`.
