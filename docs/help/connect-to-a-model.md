---
description: Connect SillyBunny to an AI model with an API key or a local server
---

SillyBunny does not come with a model of its own. Before you can chat, you will need to connect it to a *model service*: an online provider, or a server on your own computer. If you are not sure which service to pick, we recommend OpenRouter to get you started.

## Before You Start

- For an online service, get an API key from the service first. Most online services will charge you for each request.
- For a model on your own computer, start its server first. A local server usually does not require a key.

## Steps

1. Open **Backend ▸ Connections**, or press <kbd>Ctrl</kbd>+<kbd>U</kbd>.
2. Select a **Backend Type**. If you are not sure, keep **Chat Completions**.
3. Select **Source**, then select your service from the list.
4. Under **Connection**, paste your API key. For a local server, type its URL instead.
5. Select **Connect**. The status line will show **Valid** once the connection works.
6. Under **Model**, select the model that you want to chat with. If the list is empty, type the ID of the model.

> **Note:** With OpenRouter, you can select **Authorize** and skip the key entirely. SillyBunny will then get a key from your OpenRouter account.

> **Note:** SillyBunny hides your key after you select **Connect**. **Test Message** sends a real request, so an online service can charge you for it.

## Troubleshooting

- If **Missing key** shows, paste your key again, then select **Connect**.
- If the status line does not show **Valid**, check that your key and your URL are both correct.
- If the message box shows **Not connected to API!**, select **Show Me**. SillyBunny will open **Connections** for you, and your message will stay in the box.
