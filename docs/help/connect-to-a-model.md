---
description: Join SillyBunny to an AI model with an API key or a local server, then choose the model
---

SillyBunny does not contain a model. Connect it to a model service before you chat. If you do not know which service to use, start with OpenRouter.

## Before You Start

- For a hosted service, get an API key from the service. Most hosted services charge for each request.
- For a model on your own computer, start its server first. A local server usually needs no key.

## Steps

1. Open **Backend ▸ Connections**, or press <kbd>Ctrl</kbd>+<kbd>U</kbd>.
2. Select a **Backend Type**. If you are not sure, keep **Chat Completions**.
3. Select **Source**, then select your service.
4. Under **Connection**, paste your API key. For a local server, type its URL.
5. Select **Connect**. The status line shows **Valid** when the connection works.
6. Under **Model**, select the model that you want. If the list is empty, type the ID of the model.

> **Note:** With OpenRouter, you can select **Authorize** and skip the key. SillyBunny then gets a key from your OpenRouter account.

> **Note:** SillyBunny hides your key after you select **Connect**. **Test Message** sends a real request, and a hosted service can charge you for it.

## If It Does Not Work

- If **Missing key** shows, paste your key again, then select **Connect**.
- If the status line does not show **Valid**, make sure that the key and the URL are correct.
- If the message box shows **Not connected to API!**, select **Show Me**. SillyBunny opens **Connections**, and your message stays in the box.
