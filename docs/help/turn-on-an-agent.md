---
description: Turn on in-chat agents, so that they run alongside each reply in a Roleplay chat
---

An *agent* does an extra job with each reply. This is a very powerful feature that has many different implications. For example: an agent can track your story's time, another can keep a list of the items in it, and another can polish a reply's prose to your liking. Agents let you add or modify a chat's features and its writing without touching your main preset or character card. Note that an agent only runs while you have it turned on, so you choose exactly which ones work for you.

## Before You Start

You'll need to connect to a model first. Each agent sends its own requests to a model separate from the main response.

## Steps

1. Open **Backend ▸ Agents**.
2. Make sure that **Agents On** is on. This switch controls all of your agents at once.
3. If your list is empty, select **Add Agent**, then select **New Agent From Template…**. Feel free to pick any template from the ones that we bundle.
4. Turn on the switch on each agent's row that you want.

The header shows how many agents you have on, and how many tokens they add to your prompt.

> **Note:** Please keep in mind that each agent adds their own requests, so replies take longer and can add up in compute requirements. With an online service, more agents also cost you more for each reply. We suggest starting with one or two, and adding more once you know what they do. Less is more.

## Troubleshooting

- If a banner shows **Turn On**, **Agents On** is off. Select **Turn On**.
- If you'd like a cheaper or faster model for your agents, open **Agents Menu ▸ Settings**, then set **Default Connection Profile**. We typically recommend assigning a smaller model for agent tasks.
- If you need to stop the agents that are running right now, select **Stop**.
- If you'd like to turn on a whole set of agents at once, use an agent group.
