---
description: Change token counting, stopping strings, text cleanup, and reasoning trace appearance
---

The **Formatting** tab controls what happens around a reply: how SillyBunny counts tokens, where a reply stops, and how SillyBunny tidies up the text before you see it. The defaults suit most setups. Come here when replies run on too long, end in half a sentence, or show reasoning that you would rather hide.

## Steps

1. Open **Backend ▸ Formatting**.
2. Change a setting. The table below shows what each group holds.

| Group | What it holds |
|---|---|
| **Tokenizer & Padding** | How SillyBunny counts tokens. This group does not show with **Chat Completions**. |
| **Stopping Strings** | **Custom Stopping Strings** ends a reply as soon as your model writes one of your chosen texts. |
| **Reply Prefix** | **Start Reply With** puts your own text at the start of every reply, which steers how your model begins. |
| **Text Cleanup** | **Collapse Consecutive Newlines** removes empty lines. **Trim Incomplete Sentences** removes a half-finished sentence from the end of a reply. |
| **Reasoning** | How SillyBunny finds the reasoning of a model, and whether it shows the reasoning opened or folded away. |
| **Add to Prompts** | How much earlier reasoning SillyBunny sends back to your model. |
| **Rendering** | Text that SillyBunny shows as plain text instead of Markdown. |

For more detail, read the [SillyTavern Advanced Formatting page](https://docs.sillytavern.app/usage/core-concepts/advancedformatting/).

## Troubleshooting

- **Trim Incomplete Sentences** cannot repair a reply that stopped at the length limit. Raise your reply length instead.
- Token counts are only estimates when the tokenizer does not match your model, so leave a little room below the limit of your model.
