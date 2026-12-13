---
description: Turn on agents, so that they run alongside each reply in a Roleplay chat
---

An *agent* does an extra job with each reply. As an example: one agent can track the time of your story, another can keep a list of the items in it, and another can polish the prose of a reply. Agents let you add features to a chat without touching your preset. Note that an agent only runs while you have it turned on, so you choose exactly which ones work for you.

## Before You Start

You'll need to connect to a model first. To explain: each agent sends its own requests to a model.

## Steps

1. Open **Backend ▸ Agents**.
2. Make sure that **Agents On** is on. This switch controls all of your agents at once.
3. If your list is empty, select **Add Agent**, then select **New Agent From Template…**. Feel free to pick any template from the ones that we bundle.
4. Turn on the switch on the row of each agent that you want.

The header shows how many agents you have on, and how many tokens they add to your prompt.

> **Note:** Please keep in mind that each agent adds requests, so replies take longer. With an online service, more agents also cost you more for each reply. We suggest starting with one or two, and adding more once you know what they do.

## Troubleshooting

- If a banner shows **Turn On**, **Agents On** is off. Select **Turn On**.
- If you'd like a cheaper or faster model for your agents, open **Agents Menu ▸ Settings**, then set **Default Connection Profile**.
- If you need to stop the agents that are running right now, select **Stop**.
- If you'd like to turn on a whole set of agents at once, use an agent group.
