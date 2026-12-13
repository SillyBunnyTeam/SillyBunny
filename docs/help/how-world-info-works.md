---
description: Learn what a lorebook is, when its entries reach your model, and where a lorebook applies
---

In basic terms, a *lorebook* is a set of entries. Each entry holds a body of text of your choice, and keyword triggers that allow it to be activated in chat. World Info keeps that information out of your prompt until the chat actually needs it. To explain why this matters: your model can only read a limited amount of text. A lorebook lets you describe a whole world without paying for all of it in every message! Selective text is a very powerful feature, and you can use it for all sorts of things. For example, you can have a world detail that is only loaded into memory when the conversation leads into that direction.

## How It Works

SillyBunny reads your most recent messages before each reply. When it finds an entry's keyword, it adds that entry's content to the prompt. For example, if you mention a city, your model will learn about the city from the keyword match. Stop mentioning it, and the entry gradually drops out of context again. An entry with the status **Constant** stays in the prompt all the time.

Please note that your model only gets an entry's content. It doesn't see the title or the keywords, so we suggest writing the content as a complete thought.

You can attach a lorebook in one of four places:

| Where | How to set it |
|---|---|
| Every chat | **Active World(s) for All Chats** in **Global Settings** |
| One character | **Link to World Info** in the character editor |
| One persona | **Link to Persona Lorebook** on the persona page |
| One chat | **Chat Lore** in the character editor |

Keep in mind that each active entry uses a part of your context. **Context %** and **Budget Cap** in **Global Settings** limit how much World Info can take, so that it shouldn't crowd out your chat history.

Conversation mode is able to use lorebooks too. **Use Lorebooks** in **Preferences** turns them on or off.

Remember that a lorebook only informs your model of its entry contents. It cannot make any guarantees for what your model writes.

## Where to Find It

Open **Characters ▸ World Info**. For **Global Settings**, open the **World Info** menu on that tab.

Note that we have plans on expanding lorebooks in future updates, so stay tuned!

For more information on lorebooks, we strongly recommend looking at this [old-but-gold guide from kingbri](https://rentry.co/world-info-encyclopedia). Just be aware that the screenshots are based after SillyTavern's UI, not SillyBunny's.