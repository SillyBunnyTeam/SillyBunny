---
description: Select the Instruct Template, Context Template and System Prompt for a Text Completions model
---

A Text Completions model needs its prompt in a specific format. The Instruct Template sets that format. **Chat Completions** does not use these templates.

## Before You Start

Find the format that your model uses. The page of the model usually names it, for example ChatML, Llama 3 or Mistral.

## Steps

1. Open **Backend ▸ Presets**.
2. Under **Instruct Template**, turn on **Enable Instruct Mode**.
3. Select the template that matches your model.
4. Under **Context Template**, select the template with the same name.
5. Under **System Prompt**, select a system prompt.

For more about templates, read the [SillyTavern Instruct Mode page](https://docs.sillytavern.app/usage/core-concepts/instructmode/).

## If It Does Not Work

- If the model writes your lines, repeats role names or ignores instructions, the template is wrong. Select a different one.
- If you do not see these groups, your **Backend Type** is not **Text Completions**.
