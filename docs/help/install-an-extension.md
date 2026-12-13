---
description: Add a third-party extension to SillyBunny from its Git address
---

An *extension* adds a feature to SillyBunny that we didn't build in ourselves, or changes an existing one. The community has written extensions for almost everything you can think of: new looks, new tools, and whole new ways to chat. You install one from its Git repository's address. We designed SillyBunny to run extensions made for SillyTavern, although please note that we can't promise that every one works. UI modifications are the most likely place you'll see one fail.

## Before You Start

Copy the extension's address. It starts with `https://`, and it typically points to GitHub. **Only install extensions from sources you trust!** An extension runs directly inside SillyBunny, so it has the ability to read your chats, your characters, and your settings. We are not responsible for any damage caused by a third-party extension.

## Steps

1. Open **Customize ▸ Extensions**.
2. Select **Install extension**.
3. Paste the address.
4. Select **Install just for me**. If you'd like to give the extension to every account on your server, select **Install for all users** instead.
5. If you see **Install a third-party extension?**, read the warning, then confirm.

SillyBunny reloads the page whenever you turn an extension on or off. Most extensions then add their settings to **Customize ▸ Extensions**.

For more detail about extensions, read the [SillyTavern Extensions page](https://docs.sillytavern.app/extensions/).

## Troubleshooting

- If you see **Only valid HTTP and HTTPS URLs are allowed.**, check the address.
- If you see **Directory already exists**, you already have the extension. Update it instead.
- Please note that only an admin can see **Install for all users**.
- Before you look elsewhere, feel free to check **Home ▸ Bundled Extras**. We list a few extensions that we recommend there, and you can install each one with a single button.
