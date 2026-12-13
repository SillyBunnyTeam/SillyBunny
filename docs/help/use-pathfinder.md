---
description: Let an AI agent search and update your lorebooks and summarise your chat
---

Pathfinder is an agent that reads your lorebooks during a chat. It can find entries, add new facts and write summaries of the chat.

## Steps

1. Open **Customize ▸ Extensions**, then select **Pathfinder**.
2. Turn on **Enable Pathfinder for This Chat**.
3. Under **Select Lorebooks**, select the books that Pathfinder can use.
4. Under **Choose How Pathfinder Works**, select a mode:
    - **Tool Mode**, if your model supports tool calls
    - **Predictive Pipeline**, for any model

> **Note:** Pathfinder sends more requests with each reply. If you turn on both modes, it uses more tokens.

## If It Does Not Work

- If you see **Pathfinder is disabled in In-Chat Agents settings**, open **Backend ▸ Agents ▸ Agents Menu ▸ Settings**. Under **Advanced**, turn on **Enable Pathfinder Submodule**.
- If **Tool Mode** does nothing, your model does not support tool calls. Use **Predictive Pipeline**.
- To find the cause of a problem, select **Run Diagnostics**.
