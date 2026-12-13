---
description: A reply is empty or stops in the middle of a sentence
---

A reply that stops early usually reached its length limit. An empty reply usually comes from a model that used the full limit for its reasoning.

## Possible Causes

- The reply reached **Max Response Length (tokens)**.
- A reasoning model used the limit for reasoning, and no text remained. You see **The model finished reasoning but returned no reply text**.
- The service stopped the reply with an error.

## Troubleshooting Steps

1. Open **Backend ▸ Presets**.
2. Under **Generation Settings**, increase **Max Response Length (tokens)**. With **Text Completions**, the name is **Response (tokens)**.
3. For a reasoning model, decrease **Reasoning Effort**, or increase the length limit more.
4. To complete a reply that stopped, open **Chat Actions**, then select **Continue**.

> **Note:** A longer reply leaves less room for the chat history.

To continue short replies automatically, open **Customize ▸ Messages** and turn on **Auto-Continue**.
