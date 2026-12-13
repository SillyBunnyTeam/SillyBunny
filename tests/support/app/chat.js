import { pageLabel } from '../../helpers/surfaces/settle.js';

/*
 * Opens a chat from a control of Home and returns when that chat is the one that will receive a message. This module imports
 * nothing from Playwright, so it loads in Jest.
 *
 * Home starts a chat in two steps that a spec cannot tell apart on screen. The control selects the character, which loads the
 * chat that the character has (or makes its first one); a character that already had a chat file then gets a new chat on top,
 * which loads a second time and replaces the first. The greeting of the first load is on screen while the second is still
 * on its way, so a message that a spec sends then goes into a chat that the second load clears.
 */

/** How long a chat open may take. A spec that waits for a state inside the open uses the same bound as the open. */
export const DEFAULT_TIMEOUT = 30_000;

/**
 * Reads what the click will find, and counts the chat loads from now on. Runs in the page, before the click.
 * @param {{ avatar: string | null, temporary: boolean }} plan
 * @returns {Promise<{ avatar: string | null, temporary: boolean, before: string[], loadsNeeded: number }>}
 */
async function beginOpen({ avatar, temporary }) {
    const { eventSource, event_types } = await import('/scripts/events.js');
    const { characters, getPastCharacterChats } = await import('/script.js');
    const context = window.SillyTavern.getContext();

    const counter = window.sbOpenChatFromHome ?? (window.sbOpenChatFromHome = { loads: 0, listener: null });
    if (counter.listener) eventSource.removeListener(event_types.CHAT_LOADED, counter.listener);
    counter.loads = 0;
    counter.listener = () => { counter.loads += 1; };
    eventSource.on(event_types.CHAT_LOADED, counter.listener);

    if (temporary) {
        return { avatar, temporary, before: [], loadsNeeded: 1 };
    }
    // The control reads the chat files of the character before it selects the character, because the selection is what makes
    // the first file. A character that has one gets a new chat as well.
    const characterId = characters.findIndex(character => character.avatar === avatar);
    if (characterId === -1) {
        throw new Error(`The library has no character with the avatar "${avatar}".`);
    }
    const before = (await getPastCharacterChats(characterId)).map(chat => String(chat.file_name).replace(/\.jsonl$/, ''));
    // Selecting the character that is already open loads nothing.
    const selectionLoads = String(context.characterId) === String(characterId) ? 0 : 1;
    return { avatar, temporary, before, loadsNeeded: selectionLoads + (before.length > 0 ? 1 : 0) };
}

/**
 * Whether the chat that the click opened is loaded for good. A predicate of `waitForFunction()`: it runs in the page, so it
 * names nothing from this module, and it returns false while the page is not ready to answer.
 * @param {{ avatar: string | null, temporary: boolean, before: string[], loadsNeeded: number }} plan
 * @returns {boolean}
 */
export function readOpenedChat({ avatar, temporary, before, loadsNeeded }) {
    let context;
    try {
        context = window.SillyTavern.getContext();
        const loads = window.sbOpenChatFromHome?.loads ?? 0;
        if (loads < loadsNeeded) return false;
        if (temporary) return context.characterId !== undefined && /^Temporary Chat: /.test(String(context.getCurrentChatId()));
        // The id of the character's chat changes before the second load has fetched the new chat, so the id is read together
        // with the count of loads and never alone.
        return context.characters[context.characterId]?.avatar === avatar
            && Boolean(context.getCurrentChatId())
            && !before.includes(String(context.getCurrentChatId()));
    } catch {
        // `getContext()` throws while the app's modules are still initialising.
        return false;
    }
}

/**
 * Clicks a control of Home that opens a Roleplay chat (`Start New Chat`, the card button, `Temporary Chat`) and returns when
 * the chat that it opens is the open one. "Is the open one" means every load that the control starts has ended: one load for
 * a character that had no chat file, a temporary chat, or the character that is open already; two for a character that had a
 * chat file, whose second load is the new chat. The state is read from the app (the count of `CHAT_LOADED` events since the
 * click, the character, and the id of the chat against the chat files that the character had before the click), so no
 * time is waited.
 *
 * It does not wait for what a load starts after it has ended: the greeting picture, the composer's focus, the end of an
 * animation. A spec waits for the part that it reads.
 * @param {import('@playwright/test').Page} page A page that `bootApp()` started, on Home.
 * @param {import('@playwright/test').Locator} control The control to click.
 * @param {object} options
 * @param {string} [options.avatar] The avatar file of the character that the control opens; it is the character whose chat
 *   files are read. Not needed for a temporary chat.
 * @param {boolean} [options.temporary] The control opens a temporary chat, which has one load and no chat file.
 * @param {number} [options.timeout] How long the chat may take, 30 s without it.
 */
export async function openChatFromHome(page, control, { avatar, temporary = false, timeout = DEFAULT_TIMEOUT } = {}) {
    if (!temporary && (typeof avatar !== 'string' || avatar === '')) {
        throw new Error('openChatFromHome() needs `avatar`, the avatar file of the character that the control opens, to know whether a second load follows the first. A temporary chat needs none: pass `temporary: true`.');
    }
    if (temporary && avatar !== undefined) {
        throw new Error('openChatFromHome() takes `avatar` or `temporary: true`, not both: a temporary chat reads no chat files.');
    }
    const plan = await page.evaluate(beginOpen, { avatar: avatar ?? null, temporary });
    await control.click();
    try {
        await page.waitForFunction(readOpenedChat, plan, { timeout });
    } catch (error) {
        const state = await page.evaluate(() => ({ loads: window.sbOpenChatFromHome?.loads, chatId: window.SillyTavern.getContext().getCurrentChatId() })).catch(() => ({}));
        throw new Error(`${pageLabel(page)}: the chat that the control opens was not the open one after ${timeout / 1000} s. It needed ${plan.loadsNeeded} load(s) and the app had ${state.loads}; the chat is ${JSON.stringify(state.chatId)} and the character had the chats ${JSON.stringify(plan.before)} before the click. ${error.message}`);
    }
}
