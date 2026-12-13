---
description: Connect SillyBunny to an AI model through an API key or a local server
---

SillyBunny does not come with its own AI model. Before you can chat, you are required to connect it to an external *model service*. To explain: this is either an online provider that hosts models for you, or a backend server that runs a model on your own computer. Every reply that your characters write comes from this connection, so it should be the first thing you set up. If you're not sure which service to pick, we recommend OpenRouter as an easy and safe option. A single OpenRouter key gives you access to models from many providers, which makes it a great place to start!

## Before You Start

- For an online service, you'll need to create an account with the service and get an API key. Please note that most online services charge you a small amount for each request, based on how much text you send and receive.
- For a model on your own computer, start its backend server first, and provide its API URL. A local model won't charge you anything beyond the initial hardware cost needed to run it.

## Steps

1. Open **Backend ▸ Connections**, or press <kbd>Ctrl</kbd>+<kbd>U</kbd>.
2. Select a **Backend Type**. If you're not sure, keep it on **Chat Completions**, as it suits most online services.
3. Select **Source**, then pick your service from the list.
4. Under **Connection**, paste your API key. Some online services also require a URL. For a local server, just type its URL instead.
5. Select **Connect**. The status line should show **Valid** once the connection works.
6. Under **Model**, pick the model that you want to chat with. The list fills in after you connect. If your service doesn't offer a list, you can type the model's ID yourself.

> **Note:** With OpenRouter, you can select **Authorize** and skip the key entirely. SillyBunny will then get a key from your OpenRouter account for you.

> **Note:** SillyBunny hides your key after you select **Connect** for privacy reasons. Keep in mind that **Test Message** sends a real request, so an online service can charge you for it.

Models greatly differ in quality, speed, price, and how much text they can read at once. As a result, we cannot recommend any one specific model for use in SillyBunny. Feel free to experiment and switch models to find one you like.

## Troubleshooting

- If **Missing key** shows, paste your key again, then select **Connect**.
- If the status line doesn't show **Valid**, check that your key and your URL are both correct. A key with a missing character is the most common cause.
- If the message box shows **Not connected to API!**, select **Show Me**. SillyBunny will open **Connections** for you, and your message will stay in the box.
- If you'd like SillyBunny to reconnect every time you open it, turn on **Auto-connect to Last Server** in the **General** group.
