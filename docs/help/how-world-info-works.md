---
description: Learn what a lorebook is, when its entries reach your model, and where a lorebook applies
---

A *lorebook* is a set of entries. Each entry holds a piece of information, and the keywords that trigger it. World Info keeps that information out of your prompt until the chat actually needs it. This matters because your model can only read a limited amount of text. A lorebook lets you describe a whole world without paying for all of it in every message.

## How It Works

SillyBunny reads your most recent messages before each reply. When it finds a keyword of an entry, it adds the content of that entry to the prompt. Mention a city, and your model learns about the city. Stop mentioning it, and the entry drops out again. An entry with the status **Constant** stays in the prompt all the time.

Your model only gets the content of an entry. It does not see the title or the keywords, so write the content as a complete thought.

You can attach a lorebook in one of four places:

| Where | How to set it |
|---|---|
| Every chat | **Active World(s) for All Chats** in **Global Settings** |
| One character | **Link to World Info** in the character editor |
| One persona | **Link to Persona Lorebook** on the persona page |
| One chat | **Chat Lore** in the character editor |

Each active entry uses a part of your context. **Context %** and **Budget Cap** in **Global Settings** limit how much World Info can take, so that it never crowds out your chat history.

Conversation mode uses lorebooks too. **Use Lorebooks** in **Preferences** turns them on or off.

Remember that a lorebook only informs your model. It cannot guarantee what your model writes.

## Where to Find It

Open **Characters ▸ World Info**. For **Global Settings**, open the **World Info** menu on that tab.
