import { pageLabel, settle } from '../helpers/surfaces/settle.js';

/*
 * Opens a page of the shell: a settings page of the Backend or Customize shell, or a tab of the Characters shell. It is the
 * one open step for these pages, for specs and for the surface registry alike. Menus and dialogs keep the open steps of
 * their own. This module imports nothing from Playwright, so the registry loads in Jest.
 */

/**
 * The pages that `SillyBunnyShell.openTab(shell, tab)` opens, by shell. Only canonical page ids belong here.
 */
const PAGES = Object.freeze({
    left: ['connections', 'sampling', 'prompting', 'editor', 'context', 'agents'],
    right: ['appearance', 'backgrounds', 'interface', 'bars', 'chat-style', 'messages', 'replies', 'characters-prompts', 'extensions', 'data-security', 'thumbnails', 'server', 'logs'],
    characters: ['characters', 'groups', 'editor', 'world-info', 'persona', 'import'],
});

const KNOWN_IDS = Object.entries(PAGES).flatMap(([shell, tabs]) => tabs.map(tab => `${shell}:${tab}`));

/** How long a page may take to build, which is longer than a loaded machine needs for the import of its module. */
const BUILD_TIMEOUT = 30_000;

/**
 * @param {string} id
 * @returns {{ shell: string, tab: string }}
 */
function resolvePage(id) {
    const parts = String(id).split(':');
    const [shell, tab] = parts;
    if (parts.length !== 2 || !PAGES[shell]?.includes(tab)) {
        throw new Error(`openPage() does not know the page ${JSON.stringify(id)}. A page id is \`<shell>:<tab>\`; the known ids are ${KNOWN_IDS.join(', ')}.`);
    }
    return { shell, tab };
}

/**
 * Opens a page of the shell and returns when it is built, its opening animation has ended and what it shows has settled.
 *
 * "Settled" means: the settings page that hosts every page is open and has no animation of its own (it scales in when it
 * opens, and a click on a control during that moment is retried against a moving box, which scrolls the panel); a settings
 * page has its panel shown and built (an on-demand module marks it `aria-busy` until it has built it) and scrolled to the
 * top; and no animation that has an end runs inside it. A tab of the Characters shell is settled when the shell has finished
 * revealing it (the promise that `openTab` returns) and the host has stopped animating. Its caller settles the part that it
 * reads, because the host also holds every control of the other pages, and those run transitions of their own.
 *
 * Opening a page of a shell that is already open switches the page in place, with no animation to wait for.
 * @param {import('@playwright/test').Page} page A page that `bootApp()` started.
 * @param {string} id `<shell>:<tab>`: `left:connections` (Backend), `right:appearance` (Customize), `characters:persona`.
 *   The tab is the one that `SillyBunnyShell.openTab(shell, tab)` takes.
 */
export async function openPage(page, id) {
    const { shell, tab } = resolvePage(id);
    await page.waitForFunction(() => typeof window.SillyBunnyShell?.openTab === 'function');
    // The Characters shell answers with the promise of its reveal, which `evaluate` waits for.
    await page.evaluate(({ shell, tab }) => window.SillyBunnyShell.openTab(shell, tab), { shell, tab });
    if (shell === 'characters') {
        await waitForPageOpened(page, id);
        return;
    }
    // A phone can show the sidebar first; when the content pane is not showing, a DOM click on the tab shows the page. It is a
    // DOM click, because the sidebar can be inert or covered while the page opens.
    const settingsPage = page.locator('#sb-settings-page');
    if (!await settingsPage.evaluate(element => element.classList.contains('sb-settings-page--content'))) {
        await page.locator(`button[data-sb-settings-tab="${tab}"]`).evaluate(button => button.click());
    }
    await page.waitForFunction(panel => document.querySelector(`[data-sb-panel="${panel}"]`)?.getAttribute('aria-hidden') === 'false', tab);
    await waitForPageBuilt(page, tab);
    await waitForPageOpened(page, id);
    await page.locator(`[data-sb-panel="${tab}"] .sb-shell-panel-scroller`).evaluate(scroller => { scroller.scrollTop = 0; });
    await settle(page, { root: `[data-sb-panel="${tab}"]` });
}

/**
 * Waits until a settings page is built. A page that an on-demand module builds (Appearance, Interface, Messages, Formatting,
 * Presets, Sampling, Data & Security, Logs) marks its panel `aria-busy` until it has, and Appearance (and the extensions
 * list) also hides a container inside the panel the same way, so a read of the page before then sees the raw upstream rows
 * or a loading status. A loaded machine makes that import slow enough to show.
 * @param {import('@playwright/test').Page} page
 * @param {string} tab The value of `data-sb-panel`.
 */
async function waitForPageBuilt(page, tab) {
    const busy = `[data-sb-panel="${tab}"][aria-busy="true"], [data-sb-panel="${tab}"] .sb-shell-panel-scroller > [aria-busy="true"]`;
    try {
        await page.waitForFunction(selector => !document.querySelector(selector), busy, { timeout: BUILD_TIMEOUT });
    } catch {
        throw new Error(`${pageLabel(page)}: the ${tab} page was still being built after ${BUILD_TIMEOUT / 1000} s (${busy}).`);
    }
}

/**
 * Waits until the settings page that hosts the page is open and its own animation has ended. The element is animated with
 * the Web Animations API, and the app removes `sb-settings-page--opening` from its finish callback, so both are read: the
 * class says the app has handled the end, and `getAnimations()` says that none is left, also a transition of a stylesheet.
 * @param {import('@playwright/test').Page} page
 * @param {string} id
 */
export async function waitForPageOpened(page, id) {
    try {
        await page.waitForFunction(() => {
            const host = document.getElementById('sb-settings-page');
            return Boolean(host) && !host.hidden
                && !host.classList.contains('sb-settings-page--opening')
                && !host.classList.contains('sb-settings-page--closing')
                && host.getAnimations().length === 0;
        }, undefined, { timeout: BUILD_TIMEOUT });
    } catch {
        throw new Error(`${pageLabel(page)}: the settings page did not finish opening ${id} within ${BUILD_TIMEOUT / 1000} s.`);
    }
}
