---
description: A page looks wrong or stops working after I add an extension. How do I fix it?
---

A third-party extension can sometimes break a part of the interface. To explain: extensions change SillyBunny from the inside, and an extension that someone wrote for SillyTavern may not expect SillyBunny's layout. If you notice that something broke right after you installed or updated an extension, that extension should be your first suspect.

## Possible Causes

- An extension didn't load, or it requires a different extension that you turned off.
- An extension doesn't support this version of SillyBunny.
- Two extensions add the same feature, so you see controls twice.

## Troubleshooting Steps

1. Open **Customize ▸ Extensions**, then select **Manage extensions**. Any errors show at the top of the list.
2. Turn off the extension that you installed or updated last. SillyBunny reloads the page.
3. If the problem stays, turn off your other third-party extensions one at a time, until the problem goes away.
4. Once you find the extension, update it with **Menu ▸ Update all**, or delete it.

If you'd like to read the errors of your browser and the server, open **Customize ▸ Logs**.

> **Note:** Please keep in mind that we don't write or maintain third-party extensions. If an extension is exclusively broken on SillyBunny, please report it to us on our GitHub issues page, and we will look into fixing compatibility, or porting it over to SillyBunny, if it's popular enough.
