import { t } from '../i18n.js';
import { closeActionMenu, isActionMenuOpen, openActionMenu } from '../sillybunny-action-menu.js';
import { HOME_STATE_CHANGED_EVENT } from '../sillybunny-home-state.js';
import { MOTION_EASE_OUT_CUBIC, MOTION_FAST, SPRING_SHEET, play, stopMotion, transitionChange } from '../sillybunny-motion.js';
import { LAYOUT_MOBILE_QUERY } from './breakpoints.js';
import { bindHeaderLayout } from './dialog.js';
import { returnFocusTo } from './page-chain.js';
import { bindSheetGestures, createSheetHandle } from './sheet-gestures.js';
import { avoidsAutoTextFocus, blurActiveTextEntry, isTextEntryElement, shouldSkipAutoFocus } from './touch-focus.js';

const SIDE_PANEL_STYLESHEET = {
    href: 'css/sillybunny-side-panel.css?v=847812be31',
    id: 'deferred-side-panel-css',
};

const MIN_PANEL_WIDTH = 280;
const MAX_PANEL_WIDTH = 420;
const MIN_CHAT_WIDTH = 360;
const SHEET_COMPOSER_CLEARANCE = 6;
const PANEL_FOCUSABLE_SELECTOR = 'button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [href], [tabindex]:not([tabindex="-1"])';
const ROOT_LAYOUT_PROPERTIES = ['--sb-dock-start', '--sb-dock-end', '--sb-chat-offset', '--sb-chat-shift', '--sb-chat-width', '--sb-side-panel-width', '--sb-side-panel-chat-height'];
const sidePanels = new Map();

const WATCHED_ROOT_INLINE_PROPS = [
    '--sheldWidth',
    '--sb-home-width',
    '--sb-topbar-layout-offset',
    '--mainFontSize',
    'font-size',
];
const WATCHED_KEYBOARD_VIEWPORT_PROPS = [
    '--sb-keyboard-viewport-height',
    '--sb-keyboard-viewport-top',
];
const IGNORED_HEAD_STYLE_IDS = new Set(['dynamic-styles', 'dynamic-extension-styles']);
const ENV_SAFE_AREA_VARS = {
    'safe-area-inset-top': '--sb-safe-area-top',
    'safe-area-inset-right': '--sb-safe-area-right',
    'safe-area-inset-bottom': '--sb-safe-area-bottom',
    'safe-area-inset-left': '--sb-safe-area-left',
};

let cachedRootMetrics = null;
let rootStyleRevision = 0;
let cssLengthProbe = null;

function invalidateRootMetricsCache() {
    cachedRootMetrics = null;
}

function getWatchedRootInlineKey(root) {
    return WATCHED_ROOT_INLINE_PROPS.map(prop => root.style.getPropertyValue(prop).trim()).join('|');
}

function getWatchedKeyboardViewportKey(root) {
    return WATCHED_KEYBOARD_VIEWPORT_PROPS.map(prop => root.style.getPropertyValue(prop).trim()).join('|');
}

function isTrackedStyleNode(node) {
    if (!node || typeof node !== 'object') return false;
    if (node.nodeType === 3) {
        return isTrackedStyleNode(node.parentElement ?? node.parentNode);
    }
    const tag = typeof node.tagName === 'string' ? node.tagName.toUpperCase() : '';
    if (tag === 'STYLE') {
        return !IGNORED_HEAD_STYLE_IDS.has(node.id);
    }
    if (tag === 'LINK') {
        return String(node.getAttribute?.('rel') ?? node.rel ?? '').toLowerCase().split(/\s+/).includes('stylesheet');
    }
    return false;
}

function isRelevantHeadStyleMutation(mutation) {
    if (mutation.type === 'characterData') {
        return isTrackedStyleNode(mutation.target);
    }
    if (mutation.type === 'attributes') {
        const tag = typeof mutation.target?.tagName === 'string' ? mutation.target.tagName.toUpperCase() : '';
        return isTrackedStyleNode(mutation.target) || (tag === 'LINK' && mutation.attributeName === 'rel');
    }
    if (mutation.type === 'childList') {
        if (isTrackedStyleNode(mutation.target)) return true;
        for (const node of mutation.addedNodes ?? []) {
            if (isTrackedStyleNode(node)) return true;
        }
        for (const node of mutation.removedNodes ?? []) {
            if (isTrackedStyleNode(node)) return true;
        }
    }
    return false;
}

function parseOuterCssCall(value) {
    const match = /^([a-z-]+)\(/i.exec(value);
    if (!match || !value.endsWith(')')) return null;
    let depth = 0;
    for (let i = match[0].length - 1; i < value.length; i++) {
        const ch = value[i];
        if (ch === '(') {
            depth++;
        } else if (ch === ')') {
            depth--;
            if (depth === 0) {
                if (i !== value.length - 1) return null;
                return {
                    name: match[1].toLowerCase(),
                    inner: value.slice(match[0].length, i).trim(),
                };
            }
        }
    }
    return null;
}

function ensureCssLengthProbe() {
    if (cssLengthProbe?.isConnected) return cssLengthProbe;
    if (typeof document === 'undefined') return null;
    // Host on document.body rather than #movingDivs because mobile-styles.css forces #movingDivs > div to 100dvw !important and Escape handlers scan #movingDivs > div.
    const host = document.body ?? document.documentElement;
    if (!host) return null;
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.dataset.sbLengthProbe = '1';
    probe.style.cssText = 'position:fixed;left:0;top:0;height:0;min-width:0;max-width:none;box-sizing:content-box;font-size:1rem;visibility:hidden;pointer-events:none;contain:strict;border:0;padding:0;margin:0;';
    host.append(probe);
    cssLengthProbe = probe;
    return probe;
}

function measureCssLengthFallback(rawValue) {
    if (typeof rawValue !== 'string' || !rawValue.trim() || typeof getComputedStyle !== 'function') return NaN;
    const probe = ensureCssLengthProbe();
    if (!probe) return NaN;
    probe.style.width = '';
    probe.style.width = rawValue;
    if (!probe.style.width) return NaN;
    const parsed = Number.parseFloat(getComputedStyle(probe).width);
    probe.style.width = '';
    return Number.isFinite(parsed) ? parsed : NaN;
}

function splitTopLevelCssArgs(input) {
    const args = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        if (ch === '(') depth++;
        else if (ch === ')') depth = Math.max(0, depth - 1);
        else if (ch === ',' && depth === 0) {
            args.push(input.slice(start, i).trim());
            start = i + 1;
        }
    }
    args.push(input.slice(start).trim());
    return args;
}

function evaluateCssMath(expr, resolveToken) {
    let pos = 0;
    const len = expr.length;
    const skipWs = () => {
        while (pos < len && /\s/.test(expr[pos])) pos++;
    };
    const parseAdditive = () => {
        let left = parseMultiplicative();
        if (!Number.isFinite(left)) return NaN;
        while (true) {
            skipWs();
            const op = expr[pos];
            if (op !== '+' && op !== '-') break;
            pos++;
            const right = parseMultiplicative();
            if (!Number.isFinite(right)) return NaN;
            left = op === '+' ? left + right : left - right;
        }
        return left;
    };
    const parseMultiplicative = () => {
        let left = parsePrimary();
        if (!Number.isFinite(left)) return NaN;
        while (true) {
            skipWs();
            const op = expr[pos];
            if (op !== '*' && op !== '/') break;
            pos++;
            const right = parsePrimary();
            if (!Number.isFinite(right)) return NaN;
            if (op === '/') {
                if (right === 0) return NaN;
                left /= right;
            } else {
                left *= right;
            }
        }
        return left;
    };
    const parsePrimary = () => {
        skipWs();
        if (pos >= len) return NaN;
        if (expr[pos] === '+' || expr[pos] === '-') {
            const sign = expr[pos] === '-' ? -1 : 1;
            pos++;
            const value = parsePrimary();
            return Number.isFinite(value) ? sign * value : NaN;
        }
        if (expr[pos] === '(') {
            pos++;
            const value = parseAdditive();
            skipWs();
            if (expr[pos] !== ')') return NaN;
            pos++;
            return value;
        }
        const start = pos;
        let depth = 0;
        while (pos < len) {
            const ch = expr[pos];
            if (ch === '(') {
                depth++;
                pos++;
            } else if (ch === ')') {
                if (depth === 0) break;
                depth--;
                pos++;
            } else if (depth === 0 && (/\s/.test(ch) || ch === '+' || ch === '-' || ch === '*' || ch === '/')) {
                break;
            } else {
                pos++;
            }
        }
        const token = expr.slice(start, pos).trim();
        return token ? resolveToken(token) : NaN;
    };

    const result = parseAdditive();
    skipWs();
    return pos === len ? result : NaN;
}

/**
 * Resolves a CSS length or math expression (viewport, font, absolute units, `var()`, `env()`, `calc()`, `min()`, `max()`, `clamp()`)
 * into pixels without touching the DOM.
 */
export function resolveCssLengthPx(rawValue, {
    viewportWidth = 0,
    viewportHeight = 0,
    rootFontSize = 16,
    readVar = null,
    readEnv = null,
    depth = 0,
} = {}) {
    if (typeof rawValue !== 'string' || depth > 10) return NaN;
    const value = rawValue.trim();
    if (!value) return NaN;

    const unitMatch = /^([+-]?(?:\d+\.?\d*|\.\d+))(px|vw|dvw|svw|lvw|vi|dvi|svi|lvi|vh|dvh|svh|lvh|vb|dvb|svb|lvb|vmin|dvmin|svmin|lvmin|vmax|dvmax|svmax|lvmax|%|rem|em|in|cm|mm|q|pt|pc)?$/i.exec(value);
    if (unitMatch) {
        const amount = Number.parseFloat(unitMatch[1]);
        const unit = (unitMatch[2] || '').toLowerCase();
        if (!Number.isFinite(amount)) return NaN;
        switch (unit) {
            case '':
            case 'px':
                return amount;
            case 'vw':
            case 'dvw':
            case 'svw':
            case 'lvw':
            case 'vi':
            case 'dvi':
            case 'svi':
            case 'lvi':
            case '%':
                return (amount / 100) * viewportWidth;
            case 'vh':
            case 'dvh':
            case 'svh':
            case 'lvh':
            case 'vb':
            case 'dvb':
            case 'svb':
            case 'lvb':
                return (amount / 100) * viewportHeight;
            case 'vmin':
            case 'dvmin':
            case 'svmin':
            case 'lvmin':
                return (amount / 100) * Math.min(viewportWidth, viewportHeight);
            case 'vmax':
            case 'dvmax':
            case 'svmax':
            case 'lvmax':
                return (amount / 100) * Math.max(viewportWidth, viewportHeight);
            case 'rem':
            case 'em':
                return amount * rootFontSize;
            case 'in':
                return amount * 96;
            case 'cm':
                return amount * (96 / 2.54);
            case 'mm':
                return amount * (96 / 25.4);
            case 'q':
                return amount * (96 / 101.6);
            case 'pt':
                return amount * (96 / 72);
            case 'pc':
                return amount * 16;
            default:
                return NaN;
        }
    }

    const outerCall = parseOuterCssCall(value);
    if (outerCall) {
        const { name: fn, inner } = outerCall;
        const nextOptions = { viewportWidth, viewportHeight, rootFontSize, readVar, readEnv, depth: depth + 1 };
        if (fn === 'var') {
            const parts = splitTopLevelCssArgs(inner);
            const varName = parts[0];
            const fallback = parts.slice(1).join(', ').trim();
            const resolved = typeof readVar === 'function' ? String(readVar(varName) ?? '').trim() : '';
            // CSS var() uses its fallback only when the custom property is absent; a defined value that returns NaN must propagate so callers can use the DOM probe.
            if (resolved) {
                return resolveCssLengthPx(resolved, nextOptions);
            }
            return fallback ? resolveCssLengthPx(fallback, nextOptions) : NaN;
        }
        if (fn === 'env') {
            const parts = splitTopLevelCssArgs(inner);
            const envName = parts[0];
            const fallback = parts.slice(1).join(', ').trim();
            const rawResolved = typeof readEnv === 'function' ? readEnv(envName) : null;
            // Null or undefined means JS cannot read the environment variable, so return NaN to let callers use the DOM probe instead of guessing the fallback.
            if (rawResolved === null || rawResolved === undefined) {
                return NaN;
            }
            const resolved = String(rawResolved).trim();
            if (resolved) {
                return resolveCssLengthPx(resolved, nextOptions);
            }
            return fallback ? resolveCssLengthPx(fallback, nextOptions) : NaN;
        }
        if (fn === 'calc') {
            return evaluateCssMath(inner, token => resolveCssLengthPx(token, nextOptions));
        }
        if (fn === 'min' || fn === 'max') {
            const values = splitTopLevelCssArgs(inner).map(arg => resolveCssLengthPx(arg, nextOptions));
            if (values.length === 0 || values.some(v => !Number.isFinite(v))) return NaN;
            return fn === 'min' ? Math.min(...values) : Math.max(...values);
        }
        if (fn === 'clamp') {
            const values = splitTopLevelCssArgs(inner).map(arg => resolveCssLengthPx(arg, nextOptions));
            if (values.length !== 3 || values.some(v => !Number.isFinite(v))) return NaN;
            return clamp(values[1], values[0], values[2]);
        }
        return NaN;
    }

    return evaluateCssMath(value, token => (token === value ? NaN : resolveCssLengthPx(token, {
        viewportWidth,
        viewportHeight,
        rootFontSize,
        readVar,
        readEnv,
        depth: depth + 1,
    })));
}

let nextPanelTitleId = 0;
let nextOpenOrder = 0;
let layoutObserver = null;
let rootStyleObserver = null;
let headStyleObserver = null;
let lastWatchedRootInlineKey = '';
let lastKeyboardViewportKey = '';
let windowEventsBound = false;
let resizeFrame = 0;
let pendingLayoutRevealTimer = 0;
let layoutSettled = Promise.resolve();
// The open panels and their sides at the last layout. The chat animates only when this changes, never on a window resize.
let lastPanelSet = '';
let getMovingUIState = () => ({});
let setMovingUIState = () => {};
let activatedControl = null;
let previouslyActivatedControl = null;
let activationHistoryBound = false;
let shortcutBound = false;
let panelsHiddenByShortcut = [];
/** For a floating panel: the control that opened it and the trigger of the menu that held that control, read when it took the focus. */
const floatingOpeners = new WeakMap();

// Menus that close when an item is chosen. #options and #extensionsMenu are the composer menus, which have no ARIA role.
const MENU_SELECTOR = '[role="menu"], .sb-action-menu, #options, #extensionsMenu';
const ACTIVATABLE_SELECTOR = 'button, a, [role="button"], [role="menuitem"], [tabindex]:not([tabindex="-1"])';

// A menu item that opens a panel closes its menu, so the item is hidden when the panel closes. The
// control activated just before the item is the trigger that opened that menu, and it is where focus
// can go back to. Capture phase, so the history is current before the item's own click handler runs.
export function bindActivationHistory() {
    if (activationHistoryBound) return;
    activationHistoryBound = true;
    document.addEventListener('click', event => {
        const control = event.target instanceof Element ? event.target.closest(ACTIVATABLE_SELECTOR) : null;
        if (!control || control === activatedControl) return;
        previouslyActivatedControl = activatedControl;
        activatedControl = control;
    }, true);
}

/**
 * The control that opened the menu holding `opener`, or null when `opener` is not a menu item that was
 * just activated.
 * @param {Element|null} opener
 * @returns {HTMLElement|null}
 */
export function getMenuTriggerFor(opener) {
    if (!opener || opener !== activatedControl || !opener.closest(MENU_SELECTOR)) return null;
    return previouslyActivatedControl instanceof HTMLElement ? previouslyActivatedControl : null;
}

/**
 * Gives the focus back after Escape closed a floating panel that held it. The focus goes to a control of the record that was made
 * when the panel took the focus, if that control is still shown. Otherwise the control that was activated last outside the panel
 * stands in, and the send box is the fallback when that control is gone too.
 * @param {Element} panel
 */
function returnFocusAfterFloatingClose(panel) {
    // The record made when the panel took the focus: the control that opened it, or the trigger of the menu that held that control.
    const record = floatingOpeners.get(panel);
    const recorded = [record?.opener, record?.menuTrigger].find(control => control instanceof HTMLElement && control.isConnected && control.getClientRects().length > 0);
    const opener = recorded ?? [activatedControl, previouslyActivatedControl].find(control => control instanceof HTMLElement && !panel.contains(control)) ?? null;
    // The panel fades out while it still holds the focus, and `returnFocusTo()` leaves a focus that is not lost alone.
    if (document.activeElement instanceof HTMLElement && panel.contains(document.activeElement)) document.activeElement.blur();
    returnFocusTo(opener, { fallback: document.getElementById('send_textarea'), container: opener?.parentElement ?? null });
}

/**
 * The control that a floating panel (a moving-UI window) takes the focus on: the first shown control of its body, `prefer` first
 * (the selector that `focusFloatingPanel()` was given for this panel), and Close when the body has none. A text field comes last,
 * because Escape closes a panel and a field takes that key first.
 * @param {HTMLElement} panel
 * @returns {HTMLElement|null}
 */
export function floatingPanelTarget(panel) {
    const usable = element => element instanceof HTMLElement && element.getClientRects().length > 0 && !element.closest('[hidden], [inert]') && !shouldSkipAutoFocus(element);
    const controls = [...panel.querySelectorAll(PANEL_FOCUSABLE_SELECTOR)].filter(usable);
    const body = controls.filter(control => !control.closest('.panelControlBar, .dragClose'));
    const prefer = floatingOpeners.get(panel)?.prefer;
    return (prefer ? body.find(control => control.matches(prefer)) : null) ?? body.find(control => !isTextEntryElement(control)) ?? body[0] ?? controls[0] ?? null;
}

/**
 * Moves the focus into a floating panel that the user has just opened, as `openSidePanel()` does for a side panel, and records
 * the control that opened it for `returnFocusAfterFloatingClose()`. A panel that opens on its own, such as one that a saved
 * setting opens at load, is not given the focus: do not call this for it.
 * @param {Element|null} panel
 * @param {{ prefer?: string }} [options] A selector for the control that the user is expected to use first.
 */
function focusFloatingPanel(panel, { prefer = '' } = {}) {
    if (!(panel instanceof HTMLElement)) return;
    floatingOpeners.set(panel, { opener: activatedControl, menuTrigger: getMenuTriggerFor(activatedControl), prefer });
    // The keyboard layer gives the controls their Tab stop after the panel is added, and an element that has just been shown has no box yet.
    requestAnimationFrame(() => {
        if (!panel.isConnected || panel.contains(document.activeElement)) return;
        floatingPanelTarget(panel)?.focus({ preventScroll: true });
    });
}

function requireFiniteNumber(value, name, { allowZero = true } = {}) {
    if (!Number.isFinite(value) || value < 0 || (!allowZero && value === 0)) {
        throw new TypeError(`${name} must be a ${allowZero ? 'non-negative' : 'positive'} finite number`);
    }
    return value;
}

function normalizeSide(side) {
    if (side !== 'left' && side !== 'right') {
        throw new TypeError('Side panel side must be either "left" or "right"');
    }
    return side;
}

function clamp(value, minimum, maximum) {
    return Math.min(Math.max(value, minimum), maximum);
}

function resolvePersistedSide(state, defaultSide) {
    if (!state || typeof state !== 'object') {
        return defaultSide;
    }

    const leftIsUnset = state.left === 'unset' || state.left === undefined || state.left === null;
    const rightIsUnset = state.right === 'unset' || state.right === undefined || state.right === null;
    const leftIsOrigin = state.left === '0px' || state.left === '0' || state.left === 0;
    const rightIsOrigin = state.right === '0px' || state.right === '0' || state.right === 0;

    if (leftIsOrigin && !rightIsOrigin) return 'left';
    if (rightIsOrigin && !leftIsOrigin) return 'right';
    if (!leftIsUnset && rightIsUnset) return 'left';
    if (!rightIsUnset && leftIsUnset) return 'right';
    return defaultSide;
}

function validatePanelList(panels) {
    if (!Array.isArray(panels)) {
        throw new TypeError('panels must be an array');
    }

    const ids = new Set();
    return panels.map(panel => {
        if (!panel || typeof panel.id !== 'string' || panel.id.trim() === '') {
            throw new TypeError('Every open side panel must have a non-empty id');
        }
        if (ids.has(panel.id)) {
            throw new TypeError(`Duplicate open side panel id: ${panel.id}`);
        }
        ids.add(panel.id);
        return { id: panel.id, side: normalizeSide(panel.side) };
    });
}

/**
 * Lays out the open panels beside the chat. A collapsed layout (the phone layout) never docks: its one active panel is a
 * sheet whatever room there is, as an overlay split view collapses at its breakpoint.
 */
export function computeSidePanelLayout({ viewport, chat, topBarHeight, panels, collapsed = false }) {
    if (!viewport || typeof viewport !== 'object') {
        throw new TypeError('viewport must provide width and height');
    }
    if (!chat || typeof chat !== 'object') {
        throw new TypeError('chat must provide its unoccluded width');
    }

    const viewportWidth = requireFiniteNumber(viewport.width, 'viewport.width', { allowZero: false });
    const viewportHeight = requireFiniteNumber(viewport.height, 'viewport.height', { allowZero: false });
    const chatWidth = requireFiniteNumber(chat.width, 'chat.width');
    const headerHeight = requireFiniteNumber(topBarHeight, 'topBarHeight');
    const openPanels = validatePanelList(panels);
    const centeredChatLeft = (viewportWidth - chatWidth) / 2;
    const normalChatRect = {
        x: centeredChatLeft,
        y: headerHeight,
        width: chatWidth,
        height: Math.max(0, viewportHeight - headerHeight),
    };

    if (openPanels.length === 0) {
        return {
            mode: 'none',
            panelWidth: 0,
            panelRects: {},
            panelModes: {},
            sheetPanelId: null,
            chatRect: normalChatRect,
            chatOffset: centeredChatLeft,
            chatWidth,
            dockStart: 0,
            dockEnd: 0,
            chatShift: 0,
        };
    }

    const panelWidth = clamp((viewportWidth - chatWidth) / 2, MIN_PANEL_WIDTH, MAX_PANEL_WIDTH);
    const leftPanels = openPanels.filter(panel => panel.side === 'left');
    const rightPanels = openPanels.filter(panel => panel.side === 'right');
    const dockStart = leftPanels.length > 0 ? panelWidth : 0;
    const dockEnd = rightPanels.length > 0 ? panelWidth : 0;
    const availableChatWidth = viewportWidth - dockStart - dockEnd;
    const chatFitsAtConfiguredWidth = chatWidth <= availableChatWidth;
    const laidOutChatWidth = chatFitsAtConfiguredWidth ? chatWidth : availableChatWidth;
    const laidOutChatLeft = chatFitsAtConfiguredWidth
        ? clamp(centeredChatLeft, dockStart, viewportWidth - dockEnd - chatWidth)
        : dockStart;

    if (collapsed || laidOutChatWidth < MIN_CHAT_WIDTH) {
        const sheetPanelId = openPanels.at(-1).id;
        return {
            mode: 'sheet',
            panelWidth,
            panelRects: {},
            panelModes: Object.fromEntries(openPanels.map(panel => [panel.id, panel.id === sheetPanelId ? 'sheet' : 'hidden'])),
            sheetPanelId,
            chatRect: normalChatRect,
            chatOffset: centeredChatLeft,
            chatWidth,
            dockStart: 0,
            dockEnd: 0,
            chatShift: 0,
        };
    }

    const panelRects = {};
    const panelModes = {};
    const panelHeight = Math.max(0, viewportHeight - headerHeight);

    for (const [side, sidePanels] of [['left', leftPanels], ['right', rightPanels]]) {
        sidePanels.forEach((panel, index) => {
            const x = side === 'left' ? 0 : viewportWidth - panelWidth;
            const height = panelHeight / sidePanels.length;
            panelRects[panel.id] = {
                x,
                y: headerHeight + height * index,
                width: panelWidth,
                height,
            };
            panelModes[panel.id] = 'docked';
        });
    }

    return {
        mode: 'docked',
        panelWidth,
        panelRects,
        panelModes,
        sheetPanelId: null,
        chatRect: {
            x: laidOutChatLeft,
            y: headerHeight,
            width: laidOutChatWidth,
            height: Math.max(0, viewportHeight - headerHeight),
        },
        chatOffset: laidOutChatLeft,
        chatWidth: laidOutChatWidth,
        dockStart,
        dockEnd,
        chatShift: laidOutChatLeft - (viewportWidth - laidOutChatWidth) / 2,
    };
}

function createElement(tagName, className, text = '') {
    const element = document.createElement(tagName);
    element.className = className;
    if (text) element.textContent = text;
    return element;
}

function createIconButton({ className, iconName, label }) {
    const button = createElement('button', className);
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    const icon = createElement('i', `fa-solid fa-${iconName}`);
    icon.setAttribute('aria-hidden', 'true');
    button.append(icon);
    return button;
}

function createPanelShell({ id, element, title }) {
    const panel = document.createElement('aside');
    panel.className = 'sb-side-panel sb-dialog sb-dialog--window';
    panel.dataset.sbSidePanelId = id;
    panel.hidden = true;
    panel.setAttribute('role', 'complementary');

    const titleNodeId = `sb-side-panel-title-${++nextPanelTitleId}`;
    panel.setAttribute('aria-labelledby', titleNodeId);

    const header = createElement('header', 'sb-dialog__header sb-side-panel__header');
    const start = createElement('div', 'sb-dialog__header-start');
    const titles = createElement('div', 'sb-dialog__titles');
    const titleNode = createElement('h2', 'sb-dialog__title sb-side-panel__title', title);
    titleNode.id = titleNodeId;
    titles.append(titleNode);
    const controls = createElement('div', 'sb-dialog__header-end sb-side-panel__controls');

    const panelMenuLabel = t`Menu`;
    const menuButton = createIconButton({
        className: 'sb-dialog__icon-button sb-dialog__menu sb-side-panel__icon-button sb-side-panel__menu-trigger',
        iconName: 'ellipsis-vertical',
        label: panelMenuLabel,
    });
    menuButton.setAttribute('aria-haspopup', 'menu');
    menuButton.setAttribute('aria-expanded', 'false');

    const closeButton = createIconButton({
        className: 'sb-dialog__icon-button sb-dialog__close sb-side-panel__icon-button sb-side-panel__close',
        iconName: 'xmark',
        label: t`Close`,
    });

    controls.append(menuButton, closeButton);
    header.append(start, titles, controls);

    const grabHandle = createSheetHandle();
    const body = createElement('div', 'sb-dialog__body sb-side-panel__body');
    const content = createElement('div', 'sb-side-panel__content');
    content.append(element);
    body.append(content);
    panel.append(grabHandle, header, body);

    return { panel, header, unbindHeaderLayout: bindHeaderLayout(header), menuButton, closeButton, body, content };
}

function getPanelRoot() {
    return document.getElementById('movingDivs') ?? document.body;
}

function isPhoneLayout() {
    return Boolean(window.matchMedia?.(LAYOUT_MOBILE_QUERY).matches);
}

function resolveRootLengthPx(rawValue, resolveOptions) {
    const resolved = resolveCssLengthPx(rawValue, resolveOptions);
    if (Number.isFinite(resolved)) return resolved;
    return measureCssLengthFallback(rawValue);
}

function getCachedRootMetrics(viewportWidth, viewportHeight) {
    const root = document.documentElement;
    const watchedInlineKey = getWatchedRootInlineKey(root);
    const styleSheetCount = document.styleSheets?.length ?? 0;
    const customStyleText = document.getElementById('custom-style')?.textContent ?? '';
    if (
        cachedRootMetrics
        && cachedRootMetrics.viewportWidth === viewportWidth
        && cachedRootMetrics.viewportHeight === viewportHeight
        && cachedRootMetrics.watchedInlineKey === watchedInlineKey
        && cachedRootMetrics.rootStyleRevision === rootStyleRevision
        && cachedRootMetrics.styleSheetCount === styleSheetCount
        && cachedRootMetrics.customStyleText === customStyleText
    ) {
        return cachedRootMetrics;
    }

    const rootStyle = getComputedStyle(root);
    const rootFontSize = Number.parseFloat(rootStyle.fontSize) || 16;
    const readVar = name => rootStyle.getPropertyValue(name).trim();
    const readEnv = (name) => {
        const mappedVar = ENV_SAFE_AREA_VARS[String(name || '').trim().toLowerCase()];
        if (!mappedVar) return null;
        const raw = readVar(mappedVar);
        // Stop recursion and trigger the DOM probe when --sb-safe-area-* is absent or delegates straight back to env().
        return raw && !/\benv\(/i.test(raw) ? raw : null;
    };
    const resolveOptions = { viewportWidth, viewportHeight, rootFontSize, readVar, readEnv };
    const sheldWidth = resolveRootLengthPx(readVar('--sheldWidth'), resolveOptions);
    const homeWidth = resolveRootLengthPx(readVar('--sb-home-width'), resolveOptions);
    const topBarOffset = resolveRootLengthPx(readVar('--sb-topbar-layout-offset'), resolveOptions);

    cachedRootMetrics = {
        viewportWidth,
        viewportHeight,
        watchedInlineKey,
        rootStyleRevision,
        styleSheetCount,
        customStyleText,
        sheldWidth: Number.isFinite(sheldWidth) && sheldWidth > 0 ? sheldWidth : 0,
        homeWidth: Number.isFinite(homeWidth) && homeWidth > 0 ? homeWidth : 0,
        topBarOffset: Number.isFinite(topBarOffset) && topBarOffset > 0 ? topBarOffset : 0,
    };
    return cachedRootMetrics;
}

function resolveChatWidth(viewportWidth, viewportHeight = window.innerHeight, chatShellRect = null) {
    const chatShell = document.getElementById('sheld');
    if (!chatShell) return viewportWidth;

    // In the phone layout the chat is as wide as the window and a panel is a sheet over it. Above it the chat keeps its
    // configured width at every window width: the panels take the gutters and move the chat only as far as they must, and a
    // panel becomes a sheet when the chat would be under the minimum.
    if (isPhoneLayout()) return viewportWidth;

    // Home widens the shell past the user's chat width, and the panels dock against the shell that is shown.
    const shellIsWiderForHome = chatShell.dataset.sbHome === 'on'
        && getComputedStyle(chatShell).getPropertyValue('--sb-home-widened').trim() === '1';
    const metrics = getCachedRootMetrics(viewportWidth, viewportHeight);
    const configuredWidth = shellIsWiderForHome ? metrics.homeWidth : metrics.sheldWidth;

    return configuredWidth || chatShellRect?.width || chatShell.getBoundingClientRect().width || viewportWidth;
}

function readLayoutInputs(openPanels) {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const chatShell = document.getElementById('sheld');
    const chatShellRect = chatShell?.getBoundingClientRect() ?? null;
    const chat = { width: resolveChatWidth(viewport.width, viewport.height, chatShellRect) };
    let topBarHeight = chatShellRect?.top || 0;
    if (!(topBarHeight > 0)) {
        const topBarRect = document.getElementById('top-bar')?.getBoundingClientRect();
        topBarHeight = topBarRect?.height || getCachedRootMetrics(viewport.width, viewport.height).topBarOffset || 0;
    }
    return { viewport, chat, topBarHeight, panels: openPanels, collapsed: isPhoneLayout(), chatShellRect };
}

function openEntries() {
    return [...sidePanels.values()].filter(entry => entry.isOpen).sort((left, right) => left.openedAt - right.openedAt);
}

function closeEntry(entry, { restoreFocus = false, notify = true } = {}) {
    if (!entry.isOpen) return;
    entry.isOpen = false;
    stopMotion(entry.panel);
    entry.panel.style.removeProperty('transform');
    entry.shell.panel.hidden = true;
    if (isActionMenuOpen(entry.shell.menuButton)) closeActionMenu({ animate: false });

    if (notify && !entry.isClosing) {
        entry.isClosing = true;
        try {
            entry.onClose?.();
        } finally {
            entry.isClosing = false;
        }
    }

    if (restoreFocus) returnFocusTo(entry.opener, { fallback: entry.menuTrigger, container: entry.openerContainer });
}

function movePanelToDockRoot(entry) {
    const root = getPanelRoot();
    if (entry.panel.parentElement !== root) root.append(entry.panel);
}

function movePanelToSheetRoot(entry) {
    const chatShell = document.getElementById('sheld');
    const composer = document.getElementById('form_sheld');
    if (!chatShell || !composer) {
        movePanelToDockRoot(entry);
        return;
    }
    if (entry.panel.parentElement !== chatShell) chatShell.insertBefore(entry.panel, composer);
}

/**
 * The sheet sits above the composer. Where the composer has no layout box (Home hides it), the
 * sheet sits on the bottom edge of the chat shell instead.
 */
export function getSheetAnchorTop(shellRect, composer) {
    return composer.getClientRects().length > 0 ? composer.getBoundingClientRect().top : shellRect.bottom;
}

export function computeSheetGeometry({ shellRect, anchorTop, viewportHeight }) {
    const availableHeight = Math.max(0, anchorTop - shellRect.top - SHEET_COMPOSER_CLEARANCE);
    const sheetHeight = Math.min(viewportHeight / 2, availableHeight);
    const panelTop = Math.max(shellRect.top, anchorTop - sheetHeight - SHEET_COMPOSER_CLEARANCE);
    return { sheetHeight, panelTop, chatHeight: Math.max(0, panelTop - shellRect.top) };
}

function applySheetGeometry(entry) {
    const chatShell = document.getElementById('sheld');
    const chat = document.getElementById('chat');
    const composer = document.getElementById('form_sheld');
    if (!chatShell || !chat || !composer) return;

    const shellRect = chatShell.getBoundingClientRect();
    const anchorTop = getSheetAnchorTop(shellRect, composer);
    const { sheetHeight, panelTop, chatHeight } = computeSheetGeometry({ shellRect, anchorTop, viewportHeight: window.innerHeight });
    entry.panel.style.setProperty('--sb-side-panel-sheet-height', `${sheetHeight}px`);
    entry.panel.style.setProperty('--sb-side-panel-sheet-top', `${panelTop}px`);
    chat.style.setProperty('--sb-side-panel-chat-height', `${chatHeight}px`);
}

// This is not a CSS animation because a CSS animation overrides the inline transform that a drag sets. The motion helper lets a drag cancel the entry, so the sheet follows the finger at once.
function playSheetEntry(panel) {
    play(panel, [{ opacity: 0, transform: 'translateY(12px)' }, { opacity: 1, transform: 'none' }], SPRING_SHEET);
}

/** Slides the sheet down from where the finger left it, then closes through the normal path. */
function slideSheetOut(entry) {
    return new Promise(resolve => {
        const from = entry.panel.style.transform || 'none';
        entry.panel.style.removeProperty('transform');
        // Without motion, play() ends at once and the panel closes without a slide.
        play(entry.panel, [{ transform: from }, { transform: 'translateY(100%)' }], {
            duration: MOTION_FAST,
            easing: MOTION_EASE_OUT_CUBIC,
            fill: 'forwards',
            inert: true,
            onEnd: () => resolve(closeSidePanel(entry.id)),
        });
    });
}

function applyPanelRect(entry, rect) {
    entry.panel.style.setProperty('--sb-side-panel-x', `${rect.x}px`);
    entry.panel.style.setProperty('--sb-side-panel-y', `${rect.y}px`);
    entry.panel.style.setProperty('--sb-side-panel-width', `${rect.width}px`);
    entry.panel.style.setProperty('--sb-side-panel-height', `${rect.height}px`);
}

function notifySidePanelLayoutChanged() {
    window.dispatchEvent(new Event('sb:side-panel-layout'));
}

function deferPanelRevealUntilChatSettles(open, chatShell, targetRect) {
    if (pendingLayoutRevealTimer) return layoutSettled;
    const currentRect = chatShell.getBoundingClientRect();
    const chatIsMoving = Math.abs(currentRect.left - targetRect.x) > 1 || Math.abs(currentRect.width - targetRect.width) > 1;
    if (!chatIsMoving) return Promise.resolve();

    const reduceMotion = document.body.classList.contains('reduced-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) return Promise.resolve();

    open.forEach(entry => { entry.panel.style.visibility = 'hidden'; });
    layoutSettled = new Promise(resolve => {
        const reveal = () => {
            clearTimeout(pendingLayoutRevealTimer);
            pendingLayoutRevealTimer = 0;
            chatShell.removeEventListener('transitionend', onTransitionEnd);
            for (const entry of sidePanels.values()) {
                entry.panel.style.removeProperty('visibility');
            }
            resolve();
        };
        const onTransitionEnd = event => {
            if (event.target === chatShell && ['transform', 'width'].includes(event.propertyName)) reveal();
        };
        chatShell.addEventListener('transitionend', onTransitionEnd);
        pendingLayoutRevealTimer = setTimeout(reveal, 300);
    });
    return layoutSettled;
}

function updateLayout() {
    const root = document.documentElement;
    const body = document.body;
    const open = openEntries();
    const panelSet = open.map(entry => `${entry.id}:${entry.side}`).join('|');
    const panelsChanged = panelSet !== lastPanelSet;
    lastPanelSet = panelSet;

    if (open.length === 0) {
        const clearDock = () => {
            body.classList.remove('sb-has-docked-panel', 'sb-has-side-panel-sheet');
            for (const property of ROOT_LAYOUT_PROPERTIES) root.style.removeProperty(property);
        };
        const dockedShell = document.getElementById('sheld');
        if (dockedShell && panelsChanged && body.classList.contains('sb-has-docked-panel')) {
            transitionChange(dockedShell, 'data-sb-dock-moving', clearDock, { properties: ['transform', 'width'] });
        } else {
            clearDock();
        }
        document.getElementById('chat')?.style.removeProperty('--sb-side-panel-chat-height');
        for (const entry of sidePanels.values()) {
            entry.panel.classList.remove('sb-side-panel--sheet', 'sb-side-panel--left', 'sb-side-panel--right');
            entry.panel.style.removeProperty('--sb-side-panel-x');
            entry.panel.style.removeProperty('--sb-side-panel-y');
            entry.panel.style.removeProperty('--sb-side-panel-width');
            entry.panel.style.removeProperty('--sb-side-panel-height');
            entry.panel.style.removeProperty('--sb-side-panel-sheet-height');
            entry.panel.style.removeProperty('--sb-side-panel-sheet-top');
            if (entry.panel.parentElement !== entry.originalParent) {
                const insertionPoint = entry.originalPlaceholder?.parentElement === entry.originalParent
                    ? entry.originalPlaceholder
                    : entry.originalNextSibling?.parentElement === entry.originalParent ? entry.originalNextSibling : null;
                entry.originalParent?.insertBefore(entry.panel, insertionPoint);
            }
        }
        layoutObserver?.disconnect();
        layoutObserver = null;
        rootStyleObserver?.disconnect();
        rootStyleObserver = null;
        headStyleObserver?.disconnect();
        headStyleObserver = null;
        cssLengthProbe?.remove();
        cssLengthProbe = null;
        if (windowEventsBound) {
            window.removeEventListener('resize', handleExternalLayoutInvalidation);
            window.removeEventListener('orientationchange', handleExternalLayoutInvalidation);
            document.removeEventListener(HOME_STATE_CHANGED_EVENT, handleExternalLayoutInvalidation);
            windowEventsBound = false;
        }
        invalidateRootMetricsCache();
        notifySidePanelLayoutChanged();
        return;
    }

    let layoutInputs = readLayoutInputs(open.map(entry => ({ id: entry.id, side: entry.side })));
    let layout = computeSidePanelLayout(layoutInputs);
    if (layout.mode === 'sheet' && open.length > 1) {
        const visibleEntry = open.at(-1);
        open.slice(0, -1).forEach(entry => closeEntry(entry, { notify: true }));
        layoutInputs = readLayoutInputs([{ id: visibleEntry.id, side: visibleEntry.side }]);
        layout = computeSidePanelLayout(layoutInputs);
    }

    if (layout.mode === 'sheet') {
        const activeEntry = sidePanels.get(layout.sheetPanelId);
        const isEntering = Boolean(activeEntry) && !activeEntry.panel.classList.contains('sb-side-panel--sheet');
        body.classList.remove('sb-has-docked-panel');
        body.classList.add('sb-has-side-panel-sheet');
        for (const property of ROOT_LAYOUT_PROPERTIES) root.style.removeProperty(property);
        for (const entry of sidePanels.values()) {
            entry.panel.dataset.sbSidePanelSide = entry.side;
            entry.panel.classList.remove('sb-side-panel--left', 'sb-side-panel--right');
            entry.panel.classList.toggle('sb-side-panel--sheet', entry === activeEntry);
            if (entry !== activeEntry) {
                entry.panel.hidden = true;
                continue;
            }
            movePanelToSheetRoot(entry);
            entry.panel.hidden = false;
        }
        if (activeEntry) applySheetGeometry(activeEntry);
        if (isEntering) playSheetEntry(activeEntry.panel);
        notifySidePanelLayoutChanged();
        return;
    }

    const chatShell = document.getElementById('sheld');
    // A panel appears after the chat has made room for it. A resize moves the chat and the panels together.
    if (chatShell && panelsChanged) deferPanelRevealUntilChatSettles(open, chatShell, layout.chatRect);
    const chatShellRect = layoutInputs.chatShellRect ?? chatShell?.getBoundingClientRect();
    if (chatShellRect && Number.isFinite(chatShellRect.top) && Number.isFinite(chatShellRect.bottom)) {
        for (const side of ['left', 'right']) {
            const sidePanels = open.filter(entry => entry.side === side);
            const panelHeight = Math.max(0, chatShellRect.height / sidePanels.length);
            sidePanels.forEach((entry, index) => {
                const rect = layout.panelRects[entry.id];
                if (!rect) return;
                rect.y = chatShellRect.top + panelHeight * index;
                rect.height = panelHeight;
            });
        }
    }
    body.classList.remove('sb-has-side-panel-sheet');
    body.classList.add('sb-has-docked-panel');
    const writeDock = () => {
        root.style.setProperty('--sb-dock-start', `${layout.dockStart}px`);
        root.style.setProperty('--sb-dock-end', `${layout.dockEnd}px`);
        root.style.setProperty('--sb-chat-offset', `${layout.chatOffset}px`);
        root.style.setProperty('--sb-chat-shift', `${layout.chatShift}px`);
        root.style.setProperty('--sb-chat-width', `${layout.chatWidth}px`);
        root.style.setProperty('--sb-side-panel-width', `${layout.panelWidth}px`);
    };
    if (chatShell && panelsChanged) {
        transitionChange(chatShell, 'data-sb-dock-moving', writeDock, { properties: ['transform', 'width'] });
    } else {
        writeDock();
    }
    document.getElementById('chat')?.style.removeProperty('--sb-side-panel-chat-height');

    for (const entry of sidePanels.values()) {
        entry.panel.dataset.sbSidePanelSide = entry.side;
        const rect = layout.panelRects[entry.id];
        if (entry.panel.classList.contains('sb-side-panel--sheet')) {
            stopMotion(entry.panel);
            entry.panel.style.removeProperty('transform');
            entry.panel.classList.remove('sb-side-panel--sheet');
        }
        entry.panel.style.removeProperty('--sb-side-panel-sheet-height');
        entry.panel.style.removeProperty('--sb-side-panel-sheet-top');
        entry.panel.classList.toggle('sb-side-panel--left', entry.side === 'left');
        entry.panel.classList.toggle('sb-side-panel--right', entry.side === 'right');
        if (!entry.isOpen || !rect) {
            entry.panel.hidden = true;
            continue;
        }
        movePanelToDockRoot(entry);
        applyPanelRect(entry, rect);
        entry.panel.hidden = false;
    }
    notifySidePanelLayoutChanged();
}

function scheduleLayout() {
    if (resizeFrame) return;
    resizeFrame = requestAnimationFrame(() => {
        resizeFrame = 0;
        updateLayout();
    });
}

function handleExternalLayoutInvalidation() {
    invalidateRootMetricsCache();
    scheduleLayout();
}

export function shouldIgnoreLayoutResizeEntries(entries, {
    chatShell = typeof document !== 'undefined' ? document.getElementById('sheld') : null,
    body = typeof document !== 'undefined' ? document.body : null,
} = {}) {
    if (!Array.isArray(entries) || entries.length === 0) {
        return false;
    }

    // While #sheld is transitioning its dock move, intermediate #sheld width ticks are animation frames toward
    // the layout that writeDock() already committed, so re-running updateLayout() on every frame is redundant.
    if (chatShell?.hasAttribute?.('data-sb-dock-moving') && entries.every(entry => entry.target === chatShell)) {
        return true;
    }

    // In docked mode, composer (#form_sheld) height growth does not change docked panel geometry.
    if (body?.classList?.contains('sb-has-docked-panel') && !body.classList.contains('sb-has-side-panel-sheet')) {
        if (entries.every(entry => entry.target?.id === 'form_sheld')) {
            return true;
        }
    }

    return false;
}

function observeLayoutChanges() {
    if (!layoutObserver && typeof ResizeObserver !== 'undefined') {
        layoutObserver = new ResizeObserver(entries => {
            if (shouldIgnoreLayoutResizeEntries(entries)) return;
            scheduleLayout();
        });
        for (const id of ['sheld', 'top-bar', 'form_sheld']) {
            const element = document.getElementById(id);
            if (element) layoutObserver.observe(element);
        }
    }
    if (!windowEventsBound) {
        window.addEventListener('resize', handleExternalLayoutInvalidation, { passive: true });
        window.addEventListener('orientationchange', handleExternalLayoutInvalidation, { passive: true });
        // A docked shell has a fixed width, so the shell resize that the observer watches does not happen when Home starts or ends.
        document.addEventListener(HOME_STATE_CHANGED_EVENT, handleExternalLayoutInvalidation);
        windowEventsBound = true;
    }

    if (!rootStyleObserver && typeof MutationObserver !== 'undefined') {
        lastWatchedRootInlineKey = getWatchedRootInlineKey(document.documentElement);
        lastKeyboardViewportKey = getWatchedKeyboardViewportKey(document.documentElement);
        rootStyleObserver = new MutationObserver(() => {
            const watchedInlineKey = getWatchedRootInlineKey(document.documentElement);
            const keyboardViewportKey = getWatchedKeyboardViewportKey(document.documentElement);
            if (watchedInlineKey !== lastWatchedRootInlineKey) {
                lastWatchedRootInlineKey = watchedInlineKey;
                lastKeyboardViewportKey = keyboardViewportKey;
                rootStyleRevision++;
                handleExternalLayoutInvalidation();
            } else if (keyboardViewportKey !== lastKeyboardViewportKey) {
                lastKeyboardViewportKey = keyboardViewportKey;
                // Reposition docked panels to the shifted shell without flushing cached root width metrics on every keyboard frame.
                scheduleLayout();
            }
        });
        rootStyleObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    }

    if (!headStyleObserver && document.head && typeof MutationObserver !== 'undefined') {
        const attachedHeadLinkLoadListeners = new WeakSet();
        let observer = null;
        const attachHeadLinkLoadListener = (node) => {
            const tag = typeof node?.tagName === 'string' ? node.tagName.toUpperCase() : '';
            if (tag === 'LINK' && isTrackedStyleNode(node) && !attachedHeadLinkLoadListeners.has(node) && typeof node.addEventListener === 'function') {
                attachedHeadLinkLoadListeners.add(node);
                node.addEventListener('load', () => {
                    attachedHeadLinkLoadListeners.delete(node);
                    if (headStyleObserver !== observer) return;
                    rootStyleRevision++;
                    handleExternalLayoutInvalidation();
                }, { once: true });
            }
        };
        observer = new MutationObserver((mutations) => {
            if (!mutations.some(isRelevantHeadStyleMutation)) return;
            for (const mutation of mutations) {
                if (mutation.type === 'attributes') {
                    attachHeadLinkLoadListener(mutation.target);
                } else {
                    for (const node of mutation.addedNodes ?? []) {
                        attachHeadLinkLoadListener(node);
                    }
                }
            }
            rootStyleRevision++;
            handleExternalLayoutInvalidation();
        });
        headStyleObserver = observer;
        headStyleObserver.observe(document.head, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: ['rel', 'href', 'disabled', 'media'],
        });
    }
}

function focusPanel(entry) {
    // A field's Expand button sits before the field in its label row; opening a panel lands on the field, not on it.
    const focusable = [...entry.shell.content.querySelectorAll(PANEL_FOCUSABLE_SELECTOR)]
        .find(element => element.getClientRects().length > 0
            && !element.closest('[hidden], [inert]')
            && !element.matches('.editor_maximize')
            && !shouldSkipAutoFocus(element));
    const target = focusable ?? entry.shell.closeButton;
    target.focus({ preventScroll: true });
}

// The shared action menu is an anchored popover on a wide window and a bottom sheet under the overlay breakpoint.
function openPanelMenu(entry, { keyboard = false } = {}) {
    openActionMenu({
        trigger: entry.shell.menuButton,
        title: entry.title,
        keyboard,
        bounds: entry.panel,
        alignment: 'end',
        sections: [{
            items: [{
                label: t`Move to Other Side`,
                icon: 'fa-solid fa-right-left',
                onSelect: () => movePanelToOtherSide(entry),
            }],
        }],
    });
}

function movePanelToOtherSide(entry) {
    entry.side = entry.side === 'left' ? 'right' : 'left';
    const movingUIState = getMovingUIState() ?? {};
    movingUIState[entry.id] = {
        left: entry.side === 'left' ? '0px' : 'unset',
        right: entry.side === 'right' ? '0px' : 'unset',
    };
    setMovingUIState(movingUIState);
    updateLayout();
}

function bindPanelControls(entry) {
    entry.shell.menuButton.addEventListener('click', event => openPanelMenu(entry, { keyboard: event.detail === 0 }));
    entry.shell.closeButton.addEventListener('click', () => closeSidePanel(entry.id));
    entry.unbindSheetGestures = bindSheetGestures({
        surface: entry.panel,
        targets: [entry.panel],
        startSelector: '.sb-side-panel > .sb-dialog__handle, .sb-side-panel > .sb-side-panel__header',
        isActive: () => entry.panel.classList.contains('sb-side-panel--sheet'),
        requestClose: () => slideSheetOut(entry),
    });
}

function isVisibleSurface(element) {
    if (element.closest('[hidden], [inert], [aria-hidden="true"]')) return false;

    const style = getComputedStyle(element);
    return element.getClientRects().length > 0 && style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0;
}

// The settings page is a region and has no `aria-modal`, but it covers the whole window, so a shown one ranks as a modal surface.
function findShownModalSurface() {
    return [...document.querySelectorAll('[aria-modal="true"], #sb-settings-page')].find(isVisibleSurface);
}

function hasHigherPriorityEscapeSurface(event) {
    if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) {
        return true;
    }

    if (findShownModalSurface()) return true;

    const activeElement = document.activeElement;
    if (activeElement instanceof HTMLElement && (activeElement.matches('input, textarea, select') || activeElement.isContentEditable)) {
        return true;
    }

    const openOverlay = [...document.querySelectorAll('[role="menu"], [role="listbox"], .sb-picker, .sb-picker-sheet, .sb-action-popover, .sb-action-sheet')]
        .find(isVisibleSurface);
    return Boolean(openOverlay);
}

function closeTopmostSidePanelOnEscape(event) {
    if (event.key !== 'Escape') return false;

    const activeEntry = openEntries().at(-1);
    if (!activeEntry || hasHigherPriorityEscapeSurface(event)) return false;

    event.preventDefault();
    closeSidePanel(activeEntry.id);
    return true;
}

/**
 * The floating windows that upstream's Escape closer (`RossAscends-mods.js`) closes by key: the moving divs, and any other
 * `.draggable` that is in view (the zoomed avatar, the Quick Reply popout, the summary and group member popouts).
 */
const ESCAPE_FLOATING_SELECTOR = '#movingDivs > div, .draggable';

/**
 * Whether a surface is shown that Escape closes before anything else: a floating window or an open side panel. These take no
 * focus when they open, so a key handler that finds the focus elsewhere (on a control inside a message) must leave Escape to
 * the closers instead of moving the focus up and taking the key.
 * @returns {boolean}
 */
export function hasEscapeSurface() {
    return openEntries().length > 0 || [...document.querySelectorAll(ESCAPE_FLOATING_SELECTOR)].some(isVisibleSurface);
}

export function hasModalSurface() {
    return Boolean(document.querySelector('dialog[open]')) || Boolean(findShownModalSurface());
}

// F9 hides the open panels and brings the same ones back, in the order they were opened. With nothing open and nothing
// hidden by it, the key does nothing: no panel is the one to open first.
function handleShortcut(event) {
    if (event.key !== 'F9' || event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    if (hasModalSurface()) return;

    const open = openEntries();
    if (open.length > 0) {
        event.preventDefault();
        panelsHiddenByShortcut = open.map(entry => entry.id);
        open.forEach((entry, index) => closeSidePanel(entry.id, { restoreFocus: index === open.length - 1 }));
        return;
    }

    const hidden = panelsHiddenByShortcut.filter(id => sidePanels.has(id));
    panelsHiddenByShortcut = [];
    if (hidden.length === 0) return;
    event.preventDefault();
    const opener = document.activeElement;
    void (async () => {
        for (const id of hidden) await openSidePanel(id, { opener });
    })().catch(error => console.error('Could not reopen the side panels', error));
}

function bindShortcut() {
    if (shortcutBound) return;
    shortcutBound = true;
    document.addEventListener('keydown', handleShortcut);
}

export function configureMovingUIState({ getState, setState }) {
    if (typeof getState !== 'function' || typeof setState !== 'function') {
        throw new TypeError('MovingUI side-panel access requires getState and setState functions');
    }
    getMovingUIState = getState;
    setMovingUIState = setState;
}

export function registerSidePanel({ id, element, title, defaultSide, onClose, onOpen }) {
    bindActivationHistory();
    bindShortcut();
    if (typeof id !== 'string' || id.trim() === '') throw new TypeError('Side panel id must be a non-empty string');
    if (!(element instanceof HTMLElement)) throw new TypeError('Side panel element must be an HTMLElement');
    if (typeof title !== 'string' || title.trim() === '') throw new TypeError('Side panel title must be a non-empty string');
    if (typeof onClose !== 'undefined' && typeof onClose !== 'function') throw new TypeError('onClose must be a function when provided');
    if (typeof onOpen !== 'undefined' && typeof onOpen !== 'function') throw new TypeError('onOpen must be a function when provided');
    const normalizedDefaultSide = normalizeSide(defaultSide);
    if (sidePanels.has(id)) throw new Error(`Side panel is already registered: ${id}`);
    if (!element.parentElement) throw new Error(`Side panel element must be attached before registration: ${id}`);

    const originalParent = element.parentElement;
    const originalNextSibling = element.nextSibling;
    const originalPlaceholder = document.createComment('');
    originalParent.insertBefore(originalPlaceholder, element);
    const originalDisplay = element.style.display;
    const originalClass = element.classList.contains('sb-side-panel__source');
    const originalPanelId = element.dataset.sbSidePanelId;
    const shell = createPanelShell({ id, element, title });
    const entry = {
        id,
        element,
        title,
        defaultSide: normalizedDefaultSide,
        side: resolvePersistedSide(getMovingUIState()?.[id], normalizedDefaultSide),
        onClose,
        onOpen,
        originalParent,
        originalNextSibling,
        originalPlaceholder,
        originalDisplay,
        originalClass,
        originalPanelId,
        shell,
        panel: shell.panel,
        isOpen: false,
        isClosing: false,
        openedAt: 0,
        opener: null,
        menuTrigger: null,
        openerContainer: null,
        styleError: null,
        unbindSheetGestures: () => {},
    };
    entry.panel.dataset.sbSidePanelSide = entry.side;

    originalParent.insertBefore(entry.panel, originalPlaceholder);
    element.classList.add('sb-side-panel__source');
    element.dataset.sbSidePanelId = id;
    element.style.display = 'flex';
    sidePanels.set(id, entry);
    bindPanelControls(entry);
    observeLayoutChanges();

    const loader = globalThis.SillyBunnyAssets?.loadStylesheetAsync;
    entry.stylesReady = loader
        ? Promise.resolve().then(() => loader(SIDE_PANEL_STYLESHEET.href, { id: SIDE_PANEL_STYLESHEET.id })).catch(error => {
            entry.styleError = error;
        })
        : Promise.resolve();

    return Object.freeze({
        get isOpen() { return entry.isOpen; },
        open: options => openSidePanel(id, options),
        close: options => closeSidePanel(id, options),
        moveToOtherSide: () => movePanelToOtherSide(entry),
        unregister: () => unregisterSidePanel(id),
    });
}

export async function openSidePanel(id, { opener = document.activeElement } = {}) {
    const entry = sidePanels.get(id);
    if (!entry) throw new Error(`Side panel is not registered: ${id}`);
    await entry.stylesReady;
    if (entry.styleError) throw entry.styleError;

    entry.opener = opener instanceof HTMLElement ? opener : null;
    entry.menuTrigger = getMenuTriggerFor(entry.opener);
    entry.openerContainer = entry.opener?.parentElement ?? null;
    entry.openedAt = ++nextOpenOrder;
    entry.isOpen = true;
    if (avoidsAutoTextFocus()) {
        blurActiveTextEntry();
    }
    entry.element.style.display = 'flex';
    entry.panel.hidden = false;
    observeLayoutChanges();
    updateLayout();
    await layoutSettled;
    await new Promise(resolve => requestAnimationFrame(resolve));
    if (entry.isOpen) {
        entry.onOpen?.();
        focusPanel(entry);
    }
    return entry.panel;
}

export function closeSidePanel(id, { restoreFocus = true, notify = true } = {}) {
    const entry = sidePanels.get(id);
    if (!entry) return false;
    closeEntry(entry, { restoreFocus, notify });
    updateLayout();
    return true;
}

export function unregisterSidePanel(id) {
    const entry = sidePanels.get(id);
    if (!entry) return false;
    closeEntry(entry, { restoreFocus: false, notify: false });
    entry.unbindSheetGestures();
    entry.shell.unbindHeaderLayout();
    entry.element.classList.toggle('sb-side-panel__source', entry.originalClass);
    if (entry.originalPanelId === undefined) delete entry.element.dataset.sbSidePanelId;
    else entry.element.dataset.sbSidePanelId = entry.originalPanelId;
    entry.element.style.display = entry.originalDisplay;
    entry.originalParent.insertBefore(entry.element, entry.originalPlaceholder.parentElement === entry.originalParent ? entry.originalPlaceholder : null);
    entry.originalPlaceholder.remove();
    entry.panel.remove();
    sidePanels.delete(id);
    updateLayout();
    return true;
}

export function applyMovingUIState(id, state) {
    const entry = sidePanels.get(id);
    if (!entry) return false;
    entry.side = resolvePersistedSide(state, entry.defaultSide);
    updateLayout();
    return true;
}

export function resetSidePanelSides() {
    for (const entry of sidePanels.values()) entry.side = entry.defaultSide;
    updateLayout();
}

function isSidePanelElement(element) {
    return element instanceof HTMLElement && Boolean(element.closest('.sb-side-panel'));
}

function refreshSidePanelLayout() {
    invalidateRootMetricsCache();
    updateLayout();
}

globalThis.SillyBunnySidePanels = {
    registerSidePanel,
    openSidePanel,
    closeSidePanel,
    computeSidePanelLayout,
    applyMovingUIState,
    resetSidePanelSides,
    isSidePanelElement,
    closeTopmostSidePanelOnEscape,
    hasEscapeSurface,
    returnFocusAfterFloatingClose,
    focusFloatingPanel,
    refreshSidePanelLayout,
};
