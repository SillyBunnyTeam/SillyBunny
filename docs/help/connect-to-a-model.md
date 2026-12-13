---
description: Connect SillyBunny to an AI model through an API key or a local server
---

SillyBunny does not come with a model of its own. Before you can chat, you need to connect it to a *model service*: an online provider that hosts models for you, or a server that runs a model on your own computer. Every reply that your characters write comes from this connection, so it is the first thing to set up. If you are not sure which service to pick, we recommend OpenRouter. One OpenRouter key gives you access to models from many providers, which makes it a great place to start!

## Before You Start

- For an online service, create an account with the service and get an API key. Most online services charge you a small amount for each request, based on how much text you send and receive.
- For a model on your own computer, start its server first. A local server usually does not require a key, and it does not charge you anything.

## Steps

1. Open **Backend ▸ Connections**, or press <kbd>Ctrl</kbd>+<kbd>U</kbd>.
2. Select a **Backend Type**. If you are not sure, keep **Chat Completions**, which suits most online services.
3. Select **Source**, then select your service from the list.
4. Under **Connection**, paste your API key. For a local server, type its URL instead.
5. Select **Connect**. The status line will show **Valid** once the connection works.
6. Under **Model**, select the model that you want to chat with. The list fills in after you connect. If your service does not offer a list, type the ID of the model yourself.

> **Note:** With OpenRouter, you can select **Authorize** and skip the key entirely. SillyBunny will then get a key from your OpenRouter account for you.

> **Note:** SillyBunny hides your key after you select **Connect**, to keep it private. **Test Message** sends a real request, so an online service can charge you for it.

Models differ in quality, speed, price, and how much text they can read at once. You can come back to this tab and switch models at any time. Your characters and your chats will stay exactly as they are.

## Troubleshooting

- If **Missing key** shows, paste your key again, then select **Connect**.
- If the status line does not show **Valid**, check that your key and your URL are both correct. A key with a missing character is the most common cause.
- If the message box shows **Not connected to API!**, select **Show Me**. SillyBunny will open **Connections** for you, and your message will stay in the box.
- To reconnect automatically every time you open SillyBunny, turn on **Auto-connect to Last Server** in the **General** group.
