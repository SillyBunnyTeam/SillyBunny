---
description: Replies take a long time to start or to complete
---

The speed of a reply depends on the model, the size of the prompt, the length of the reply and the number of agents.

## Possible Causes

- The model is slow, or the service is busy.
- **Streaming** is off, so you see the reply only when it is complete.
- The prompt or the reply is very long.
- Agents send more requests before and after each reply.
- A reasoning model thinks before it writes.

## Troubleshooting Steps

1. Open **Backend ▸ Presets**. Under **Generation Settings**, turn on **Streaming**.
2. Decrease **Max Response Length (tokens)** and **Context Size (tokens)**.
3. For a reasoning model, decrease **Reasoning Effort**.
4. Open **Backend ▸ Agents** and turn off the agents that you do not need.
5. Try a faster model.

To see how long each reply takes, turn on **Message Timer** in **Customize ▸ Appearance ▸ Visual Toggles**.
