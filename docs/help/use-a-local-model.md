---
description: Connect to a model on your own computer, such as KoboldCpp, llama.cpp, or Ollama
---

You can run a model on your own computer and connect SillyBunny to it. A *local model* does not charge you for each request, and your chats never leave your machine. In exchange, your memory and your graphics card limit how large and how fast the model can be. A local model can still refuse a request or make mistakes, just like an online one.

## Before You Start

Install a model server, then start it with a model of your choice. SillyBunny does not install the server for you, and we cannot help with its setup. Take note of the URL that the server shows when it starts.

## Steps

1. Open **Backend ▸ Connections**.
2. Set **Backend Type** to **Text Completions**.
3. Select **Source**, then select your server. For example, select **KoboldCpp**, **llama.cpp**, or **Ollama**.
4. Type the URL of your server. The box shows an example for each Source, such as `http://127.0.0.1:5001` for KoboldCpp.
5. Select **Connect**.
6. Open **Backend ▸ Presets**, then set **Context (tokens)** to the context size that you gave your server. The two values need to match, or your server will cut off part of your prompt.

> **Note:** A server that speaks the OpenAI format also works with **Chat Completions**. Select the Source **Custom (OpenAI-compatible)**, then type the URL. LM Studio is one example.

Most local models expect their prompt in a specific format. Once you connect, select the Instruct Template and the Context Template that match your model. The page of your model usually tells you which ones to use.

## Troubleshooting

- Check that your server is running, and that the URL and the port are both correct.
- If SillyBunny runs in Docker, type `host.docker.internal` in the URL instead of `127.0.0.1`. Inside Docker, `127.0.0.1` points at the container, not at your computer.
- If your model writes your lines for you or repeats role names, your templates do not match your model. Select a different Instruct Template.
