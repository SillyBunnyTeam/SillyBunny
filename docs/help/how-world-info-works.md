---
description: What a lorebook is, when its entries reach the model, and where a lorebook applies
---

A lorebook is a set of entries. Each entry holds a fact and the keywords that trigger it. World Info keeps facts out of the prompt until the chat needs them.

## How It Works

SillyBunny reads the most recent messages. When it finds a keyword of an entry, it adds the content of that entry to the prompt. An entry with the status **Constant** is always in the prompt.

The model gets only the content. It does not get the title or the keywords.

A lorebook applies in one of four places:

| Where | How to set it |
|---|---|
| Every chat | **Active World(s) for All Chats** in **Global Settings** |
| One character | **Link to World Info** in the character editor |
| One persona | **Link to Persona Lorebook** on the persona page |
| One chat | **Chat Lore** in the character editor |

Each entry uses a part of the context. **Context %** and **Budget Cap** in **Global Settings** set the limit.

Conversation mode uses lorebooks too. **Use Lorebooks** in **Preferences** turns them on or off.

A lorebook guides the model. It does not guarantee what the model writes.

## Where to Find It

Open **Characters ▸ World Info**. For **Global Settings**, open the **World Info** menu on that tab.
