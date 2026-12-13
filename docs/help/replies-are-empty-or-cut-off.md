---
description: A reply is empty, or stops in the middle of a sentence. How do I get full replies?
---

A reply that stops early has usually reached its length limit. An empty reply usually comes from a model that spent the whole limit on its reasoning.

## Possible Causes

- The reply reached **Max Response Length (tokens)**.
- A reasoning model used the limit for reasoning, and no text was left. You will see **The model finished reasoning but returned no reply text**.
- The service stopped the reply with an error.

## Troubleshooting Steps

1. Open **Backend ▸ Presets**.
2. Under **Generation Settings**, raise **Max Response Length (tokens)**. With **Text Completions**, the name is **Response (tokens)**.
3. For a reasoning model, lower **Reasoning Effort**, or raise the length limit further.
4. To finish a reply that stopped, open **Chat Actions**, then select **Continue**.

> **Note:** A longer reply leaves less room for your chat history.

To continue short replies automatically, open **Customize ▸ Messages**, then turn on **Auto-Continue**.
