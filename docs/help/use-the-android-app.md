---
description: Install SillyBunny on an Android phone or tablet, update it, and keep your data safe
---

Our *Android app* runs the full SillyBunny server on your phone or tablet. You don't need a computer at all, and you get the same features as the Windows/Mac/Linux installers. Don't worry about the setup, as the app handles it for you the first time that you open it.

## Before You Start

You'll need Android 10 or later, a 64-bit ARM device, and about 1.34 GB of free storage. Most phones from recent years should qualify. Please stay connected to the internet during the setup, because the app downloads SillyBunny itself.

## Steps

1. Download the app from the [SillyBunny releases page](https://github.com/SillyBunnyTeam/SillyBunny/releases/latest).
2. Open the file that you downloaded. If Android asks, allow your browser to install apps.
3. Open **SillyBunny**. The first screen should show **Set up SillyBunny**.
4. Give the permissions that the app asks for:
    - **Notifications** shows you the setup's progress and the server's state.
    - **Background use** stops Android from pausing the server when you switch apps.
    - **Local network** lets you connect to a model server on your Wi-Fi. Feel free to skip it otherwise.
5. Please wait for the setup to finish. SillyBunny then opens inside the app.

If you'd like to update the app, select the gear in the title bar. Then open **Updates** and select **Check for app updates**. Note that SillyBunny updates itself whenever the server starts, because **Auto-update SillyBunny** starts turned on.

If you'd like more visual space, try enabling the **Full screen** toggle. Select the gear in the title bar, then turn it on under **Device**. This hides the title bar along with Android's native status and navigation bars. Don't worry, they aren't gone! Swipe down from the top of the screen to bring them back for a few seconds.

> **Note:** Please keep in mind that Android doesn't back up the app's data, and it doesn't copy the data to a new phone. If you uninstall the app, Android deletes your data. Use **Download Backup** in **Customize ▸ Data & Security** first. Be careful!

## Troubleshooting

- If you see **Not enough free storage**, free up the amount that the message shows, then try again.
- If the server doesn't start, select **Use Node.js** on the error screen.
- If you see **App update required**, update the app first. SillyBunny waits with its own update until you do.
- If an update breaks SillyBunny, don't worry! Select the gear, then open **Maintenance** and select **Repair installation…**. The repair downloads a fresh copy and keeps your data.
