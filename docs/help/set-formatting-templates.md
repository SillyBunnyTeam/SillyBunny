---
description: Select the Instruct Template, Context Template, and System Prompt for a Text Completions model
---

The Text Completions backend expects its prompt in a model-specific format, with special markers around each turn. The *Instruct Template* adds those markers, and the *Context Template* arranges your character, your persona, and your World Info inside the prompt. Get these right, and a local model should behave. Get them wrong, and even a good model can behave strangely, or write absolute nonsense! Please note that **Chat Completions** doesn't use these templates at all, because the service formats the prompt for you. This is why we recommend Chat Completions by default.

## Before You Start

You'll need to find out which format your model uses. The model's page typically names it. For example: ChatML, Llama 3, or Mistral.

## Steps

1. Open **Backend ▸ Presets**.
2. Under **Instruct Template**, turn on **Enable Instruct Mode**.
3. Pick the template that matches your model.
4. Under **Context Template**, pick the template with the same name.
5. Under **System Prompt**, pick a system prompt of your choice. This holds the main instructions for your model.

For more detail about templates, read the [SillyTavern Instruct Mode page](https://docs.sillytavern.app/usage/core-concepts/instructmode/).

## Troubleshooting

- If you notice that your model writes your lines, repeats role names, or ignores instructions, the template likely doesn't match. Try a different one.
- If you can't see these groups, your **Backend Type** isn't **Text Completions**.
