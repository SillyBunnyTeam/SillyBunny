---
description: What a preset holds, and how presets, templates and the prompt fit together
---

A preset tells the model how to write. It does not hold your character, your persona or your chat.

## How It Works

SillyBunny builds each prompt from five parts: the preset, the character card, your persona, World Info and the chat history.

The content of a preset depends on the backend type:

| Backend type | What the preset holds |
|---|---|
| **Chat Completions** | The sampling settings and the list of prompts, with their order |
| **Text Completions** | The sampling settings only |

With **Text Completions**, the System Prompt, the Instruct Template and the Context Template are separate. You select each one by itself.

**Preset API/Sampler Linking** sets what changes when you select a preset. A preset can also change your model and your sampling settings.

## Where to Find It

| Tab | What it holds |
|---|---|
| **Backend ▸ Presets** | The preset list, the reply length and the context size |
| **Backend ▸ Sampling** | Temperature and the other sampling settings |
| **Backend ▸ Editor** | The text and the order of the prompts |
| **Backend ▸ Formatting** | Token counts, stopping strings and text cleanup |
