import { t } from '../i18n.js';
import { loadListEditorStyles } from '../sillybunny-editor/list-shell.js';
import { createStatusPage } from '../sillybunny-editor/status-page.js';
import { createArtPanel, createHeroArt } from './art-layout.js';
import { chooseHeroArt } from './art-sources.js';
import { mountAssistants } from './assistants-view.js';
import { beginPanelLifetime, fitCardFooters, fitHomeHeader } from './footer-fit.js';
import { captureHomeFocus, getVisibleRegions, parseDisplayMode, restoreHomeFocus } from './focus.js';
// Listens for the Getting Started signals from the moment the app loads, not from the first render of Home.
import './getting-started-boot.js';
import { getSharedGettingStartedState } from './getting-started.js';
import { openShellTarget } from './shell-targets.js';
import { describeTiles, mountTiles } from './tiles-view.js';
// The APP_READY listener that opens Welcome has to exist before that event fires, so it is imported here, at load, and not on the first render of Home.
import './welcome-boot.js';
import { openAbout, openAssistantPicker, openBundledExtras, openGettingStarted, openHelp, openKeyboardShortcuts, showWelcome } from './windows.js';

const pendingMenuTriggers = new WeakSet();

/**
 * @typedef {object} HomeContext
 * @property {string} version The displayed client version.
 * @property {() => string} getDisplayMode Reads the stored display mode.
 * @property {(mode: string) => void} setDisplayMode Applies and stores a display mode.
 * @property {() => unknown} openRecentChatsSettings
 * @property {() => unknown} [retryRecentChats] Asks for the recent chats again, after a request for them failed.
 * @property {AssistantsContext} assistants What the assistant cards show and do.
 *
 * @typedef {Pick<Parameters<typeof mountAssistants>[1], 'getCards' | 'actions' | 'getThumbnailUrl'> & {
 *   getPickerEntries: () => import('./assistant-cards.js').PickerEntry[],
 *   setPointer: (avatar: string | null) => Promise<void>,
 * }} AssistantsContext `setPointer` writes the account's assistant pointer, `null` clears it, and it never rejects.
 */

/**
 * Shows the regions that a display mode lists and hides the rest, without rendering the panel again.
 * @param {HTMLElement} panel The `.welcomePanel` root.
 * @param {unknown} mode
 * @returns {'full' | 'compact' | 'list'} The mode that was applied.
 */
export function applyDisplayMode(panel, mode) {
    const safeMode = parseDisplayMode(mode);
    const visible = new Set(getVisibleRegions(safeMode));
    panel.dataset.homePanelMode = safeMode;
    panel.querySelectorAll('[data-sb-home-region]').forEach((region) => {
        if (region instanceof HTMLElement) {
            region.hidden = !visible.has(region.dataset.sbHomeRegion ?? '');
        }
    });
    describeTiles(panel);
    return safeMode;
}

function getVersionLabel(version) {
    return String(version ?? '').trim().replace(/^SillyBunny\s+/i, '');
}

/**
 * The empty Recent Chats list holds a stand-in where its mascot goes, so the template does not depend on the art
 * code. It becomes the art panel here, in the same place and region, so a display mode hides it as before.
 * @param {HTMLElement} panel
 */
function mountEmptyStateArt(panel) {
    for (const standIn of panel.querySelectorAll('.sbHomeEmpty > [data-sb-art-placeholder="empty-tewi"]')) {
        const { panel: art } = createArtPanel(['empty-tewi']);
        art.dataset.sbHomeRegion = standIn instanceof HTMLElement ? (standIn.dataset.sbHomeRegion ?? '') : '';
        standIn.replaceWith(art);
    }
}

function mountFilteredEmptyState(panel) {
    const container = panel.querySelector('[data-recent-chat-empty-state="filtered"]');
    if (!container) {
        return null;
    }

    const { element } = createStatusPage({
        state: 'no-results',
        icon: 'filter',
        title: t`No Matching Chats`,
        description: t`No chats match this filter. Choose All to see every chat.`,
        compact: true,
    });
    container.append(element);
    return holdUntilStatusPageStyles(container);
}

/**
 * A failed request for the recent chats is a status page with the one action that can resolve it. The status page
 * takes its base styles from a sheet that Home does not wait for, so it stays unpainted until the sheet is ready.
 * @param {HTMLElement} panel
 * @param {() => unknown} [retry] Asks for the recent chats again.
 */
function mountFailedState(panel, retry) {
    const container = panel.querySelector('[data-recent-chat-empty-state="failed"]');
    if (!container) {
        return;
    }

    const { element } = createStatusPage({
        state: 'error',
        title: t`Chats Not Loaded`,
        description: t`The recent chats could not be loaded.`,
        actions: retry ? [{ label: t`Try Again`, primary: true, onActivate: () => void retry() }] : [],
        compact: true,
    });
    container.append(element);
    container.style.visibility = 'hidden';
    loadListEditorStyles()
        .catch(error => console.warn('Failed to load the status page styles for Home.', error))
        .finally(() => container.style.removeProperty('visibility'));
}

/**
 * The status page takes its base styles from the deferred editor-shell sheet, which Home does not wait for. The
 * container shows when a filter has no match. The first time it shows, it stays invisible until the sheet is
 * ready, which is at once when the sheet has loaded already.
 * @param {HTMLElement} container
 */
function holdUntilStatusPageStyles(container) {
    const watcher = new MutationObserver(() => {
        if (container.classList.contains('displayNone')) {
            return;
        }
        watcher.disconnect();
        container.style.visibility = 'hidden';
        loadListEditorStyles()
            .catch(error => console.warn('Failed to load the status page styles for Home.', error))
            .finally(() => container.style.removeProperty('visibility'));
    });
    watcher.observe(container, { attributes: true, attributeFilter: ['class'] });
    return () => watcher.disconnect();
}

function mountMenuButton(panel, { getDisplayMode, setDisplayMode, openRecentChatsSettings }, gettingStarted) {
    const button = panel.querySelector('.sbHomeMenuButton');
    if (!(button instanceof HTMLElement)) {
        return;
    }

    const actions = {
        setDisplayMode,
        openRecentChatsSettings,
        showWelcome,
        showGettingStarted: () => gettingStarted.setHidden(false),
        openPreferences: () => openShellTarget('customize'),
        openKeyboardShortcuts,
        openHelp,
        openAbout,
    };
    button.addEventListener('click', (event) => {
        if (pendingMenuTriggers.has(button)) {
            return;
        }
        const keyboard = event.detail === 0;
        const menuState = { displayMode: getDisplayMode(), gettingStartedHidden: gettingStarted.isHidden() };
        pendingMenuTriggers.add(button);
        import('./menu.js')
            .then(({ openHomeMenu }) => {
                if (!button.isConnected) {
                    return;
                }
                openHomeMenu(button, menuState, actions, { keyboard });
            })
            .catch(error => console.error('Could not open the Home menu.', error))
            .finally(() => pendingMenuTriggers.delete(button));
    });
}

/**
 * Fills a rendered Home panel: the hero art for the time of day, version, external links, menu, tiles, assistants,
 * empty states and the display mode. The observers and the subscription that follow the panel stop when it leaves
 * `#chat` or when the next panel is mounted.
 * @param {HTMLElement} panel The `.welcomePanel` root, before or after it is attached.
 * @param {HomeContext} context
 * @returns {{ remountAssistants: () => void }} `remountAssistants` makes the cards again from the context, for a status
 *   that arrived after the panel was mounted. It keeps the focus on the control that had it.
 */
export function mountHome(panel, context) {
    const lifetime = beginPanelLifetime(panel);
    const heroRegion = panel.querySelector('[data-sb-home-region="hero"]');
    if (heroRegion) {
        const hero = createHeroArt(chooseHeroArt(new Date()));
        lifetime.keep('hero', hero.stop);
        heroRegion.prepend(hero.panel);
    }
    panel.querySelectorAll('[data-sb-home-version]').forEach((node) => {
        node.textContent = getVersionLabel(context.version);
    });
    panel.querySelectorAll('a[data-sb-external-link]').forEach((link) => {
        link.setAttribute('target', '_blank');
        link.setAttribute('rel', 'noopener noreferrer');
    });
    const gettingStarted = getSharedGettingStartedState();
    mountEmptyStateArt(panel);
    const stopFilteredEmptyStyles = mountFilteredEmptyState(panel);
    if (stopFilteredEmptyStyles) {
        lifetime.keep('filtered-empty-styles', stopFilteredEmptyStyles);
    }
    mountFailedState(panel, context.retryRecentChats);
    mountMenuButton(panel, context, gettingStarted);
    lifetime.keep('tiles', mountTiles(panel, {
        state: gettingStarted,
        onRowChanged: () => applyDisplayMode(panel, panel.dataset.homePanelMode),
        openGettingStarted,
        openBundledExtras,
        openHelp,
    }));
    const { getPickerEntries, getThumbnailUrl, setPointer } = context.assistants;
    const mountCards = () => {
        mountAssistants(panel, {
            ...context.assistants,
            openPicker: () => openAssistantPicker({ getEntries: getPickerEntries, getThumbnailUrl, choose: setPointer }),
            removeAssistant: () => setPointer(null),
        });
        lifetime.keep('footers', fitCardFooters(panel));
    };
    mountCards();
    lifetime.keep('header', fitHomeHeader(panel));
    applyDisplayMode(panel, context.getDisplayMode());

    return {
        remountAssistants() {
            const grid = panel.querySelector('[data-sb-home-list="assistants"]');
            const focus = grid?.contains(document.activeElement) ? captureHomeFocus(panel) : null;
            mountCards();
            // The art of a card is a region of its own, which the display mode hides in Compact.
            applyDisplayMode(panel, panel.dataset.homePanelMode);
            restoreHomeFocus(panel, focus);
        },
    };
}
