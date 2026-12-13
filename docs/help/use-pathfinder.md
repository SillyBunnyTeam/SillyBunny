---
description: Let an AI agent search and update your lorebooks, and summarise your chat
---

*Pathfinder* is an agent that reads your lorebooks during a chat and automatically updates them. A normal lorebook waits for a keyword. Pathfinder instead thinks about what the scene needs and looks it up, so it can find an entry even when nobody says its keyword. It can also write new entries as your story unfolds, and keep summaries of a long chat. Think of it as a way to turn a lorebook into a memory that grows with your story!

## Steps

1. Open **Customize ▸ Extensions**, then select **Pathfinder**.
2. Turn on **Enable Pathfinder for This Chat**.
3. Under **Select Lorebooks**, pick the lorebooks that Pathfinder may read and change.
4. Under **Choose How Pathfinder Works**, pick a mode:
    - **Tool Mode**, if your model supports tool calls. Your model decides for itself when to search or write.
    - **Predictive Pipeline**, for any model. Pathfinder searches before each reply.

> **Note:** Please keep in mind that Pathfinder sends more requests with each reply. If you turn on both modes, it uses more tokens. If you'd like more control, you can make Pathfinder ask you before it changes a lorebook.

Pathfinder support is considered experimental, and will likely be reworked entirely with future updates. Please stay tuned.

## Troubleshooting

- If you see **Pathfinder is disabled in In-Chat Agents settings**, open **Backend ▸ Agents ▸ Agents Menu ▸ Settings**. Under **Advanced**, turn on **Enable Pathfinder Submodule**.
- If you notice that **Tool Mode** does nothing, your model likely doesn't support tool calls. Use **Predictive Pipeline** instead.
- If you're not sure what's wrong, select **Run Diagnostics**.
