---
description: A page looks wrong or stops working after I add an extension. How do I fix it?
---

A third-party extension can break a part of the interface. Extensions change SillyBunny from the inside, and an extension that someone wrote for SillyTavern may not expect our layout. If something broke right after you installed or updated an extension, that extension is your first suspect.

## Possible Causes

- An extension did not load, or it requires a different extension that you turned off.
- An extension does not support this version of SillyBunny.
- Two extensions add the same feature, so you see controls twice.

## Troubleshooting Steps

1. Open **Customize ▸ Extensions**, then select **Manage extensions**. Any errors show at the top of the list.
2. Turn off the extension that you installed or updated last. SillyBunny reloads the page.
3. If the problem stays, turn off your other third-party extensions one at a time, until the problem goes away.
4. Once you find the extension, update it with **Menu ▸ Update all**, or delete it.

To read the errors of your browser and the server, open **Customize ▸ Logs**.

> **Note:** We do not write third-party extensions, and we cannot repair them. Please report the problem to the author of the extension.
