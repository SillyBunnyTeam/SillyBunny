---
description: Turn prompts on or off, reorder them, and edit the instructions that your model gets
---

The *prompt editor* shows the instructions that SillyBunny sends to your model, in the order that it sends them. With **Chat Completions**, it is a list of prompts that you can turn on, turn off, reorder, and edit. This is where a preset does its work, and where you can make a preset your own. A prompt near the end of the list usually has more influence on the reply than one near the start.

## Steps

1. Open **Backend ▸ Editor**.
2. To turn a prompt on or off, use the switch on its row. Your model does not receive a prompt that you turn off.
3. To change the order, drag a row. You can also press <kbd>Alt</kbd>+<kbd>↑</kbd> or <kbd>Alt</kbd>+<kbd>↓</kbd>.
4. To change the text, select a prompt, then edit **Prompt Content**.
5. To add a prompt of your own, select **Add Prompt**.
6. Press <kbd>Ctrl</kbd>+<kbd>S</kbd> to save.

Some rows stand for parts that SillyBunny fills in for you, such as the character description, your persona, World Info, and the chat history. You can move those rows, but their content comes from elsewhere.

> **Note:** SillyBunny saves the list in your selected preset. For more detail about each field, read the [SillyTavern Prompt Manager page](https://docs.sillytavern.app/usage/prompts/prompt-manager/).

## Troubleshooting

- You can only reorder rows while **Sort** is **Prompt Order** and the search field is empty.
- If the header shows **Read-only**, you cannot change that built-in preset. Save it with a new name first.
- With **Text Completions**, the editor shows the **System Prompt**, the **Instruct Template**, and the **Context Template** instead.
- **Characters ▸ Editor** is a different tab. It edits your characters.
