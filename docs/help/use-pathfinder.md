---
description: Let an AI agent search and update your lorebooks, and summarise your chat
---

*Pathfinder* is an agent that reads your lorebooks during a chat. A normal lorebook waits for a keyword. Pathfinder instead thinks about what the scene needs and looks it up, so it can find an entry even when nobody says its keyword. It can also write new entries as your story unfolds, and keep summaries of a long chat. Pathfinder turns a lorebook into a memory that grows with your story.

## Steps

1. Open **Customize ▸ Extensions**, then select **Pathfinder**.
2. Turn on **Enable Pathfinder for This Chat**.
3. Under **Select Lorebooks**, select the lorebooks that Pathfinder may read and change.
4. Under **Choose How Pathfinder Works**, select a mode:
    - **Tool Mode**, if your model supports tool calls. Your model decides for itself when to search or write.
    - **Predictive Pipeline**, for any model. Pathfinder searches before each reply.

> **Note:** Pathfinder sends more requests with each reply. If you turn on both modes, it uses more tokens. You can make Pathfinder ask you before it changes a lorebook.

## Troubleshooting

- If you see **Pathfinder is disabled in In-Chat Agents settings**, open **Backend ▸ Agents ▸ Agents Menu ▸ Settings**. Under **Advanced**, turn on **Enable Pathfinder Submodule**.
- If **Tool Mode** does nothing, your model does not support tool calls. Use **Predictive Pipeline** instead.
- To find the cause of a problem, select **Run Diagnostics**.
