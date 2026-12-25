/**
 * The in-page half of the keyboard audit (`keyboard-audit.js`). Both functions are serialised by Playwright, so each is self-contained and
 * imports nothing. `initKeyboardRecorder` runs before the app boots (an init script) and records what a user did to open a surface: the
 * clicks and the Return and Space keys on a control, and the last key and context-menu events. `installKeyboardProbe` runs after a boot or a
 * reload and puts `window.__kb` on the page: what is a control, where the focus is, which element shows a focus ring, which overlay opened.
 *
 * The probe reads the page and changes nothing but the focus and its own sentinels (two invisible focusable spans on each side of the root,
 * which mark where a walk with Tab starts and ends).
 */

export function initKeyboardRecorder() {
    if (window.__kb0) {
        return;
    }
    window.__kb0 = true;
    /** What the user did to a control: a click, a secondary click, or Return or Space. The newest 300 are kept. */
    window.__kbActions = [];
    window.__kbCtx = { lastContext: null, lastKey: null };
    const remember = (kind, event) => {
        // Whether the control was shown when it was pressed: a menu item is gone once its menu closed, and a hidden control is no opener.
        const target = event.target;
        const visible = target instanceof Element && target.getClientRects().length > 0 && getComputedStyle(target).visibility !== 'hidden';
        window.__kbActions.push({ kind, target, trusted: event.isTrusted, visible });
        if (window.__kbActions.length > 300) {
            window.__kbActions.shift();
        }
    };
    window.addEventListener('click', event => remember('click', event), true);
    window.addEventListener('contextmenu', event => {
        window.__kbCtx.lastContext = event;
        remember('contextmenu', event);
    }, true);
    window.addEventListener('keydown', event => {
        window.__kbCtx.lastKey = event;
        if (event.key === 'Enter' || event.key === ' ') {
            remember('key', event);
        }
    }, true);
}

export function installKeyboardProbe() {
    if (window.__kb) {
        return;
    }
    const NATIVE = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [contenteditable=""], [contenteditable="true"], audio[controls], video[controls]';
    const ROLE = '[role="button"], [role="switch"], [role="checkbox"], [role="tab"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="slider"], [role="combobox"], [role="radio"], [role="link"], [role="treeitem"], [role="spinbutton"], [role="textbox"], [role="searchbox"]';
    const CLASSES = '.menu_button, .right_menu_button, .interactable, .custom_interactable, .drawer-icon';
    const CONTROL = `${NATIVE}, ${ROLE}, ${CLASSES}`;
    const SKIP_TAGS = new Set(['OPTION', 'OPTGROUP', 'SCRIPT', 'STYLE', 'HTML', 'BODY', 'SVG', 'PATH', 'USE', 'G', 'CIRCLE', 'RECT', 'LINE', 'POLYLINE', 'POLYGON']);
    const FORM_VALUE = 'select, textarea, input:not([type="button"], [type="submit"], [type="reset"], [type="checkbox"], [type="file"], [type="image"], [type="text"], [type="search"], :not([type])), [role="slider"], [role="spinbutton"], [role="radio"], [contenteditable=""], [contenteditable="true"]';
    const GROUP_ROLES = '[role="tablist"], [role="radiogroup"], [role="menu"], [role="listbox"], [role="toolbar"], [role="grid"], [role="tree"], [role="group"]';
    const SENTINEL = 'data-kbp-sentinel';
    /** The grips that a pointer drags a row by, inside a sortable list. */
    const GRIPS = '.ui-sortable-handle, .drag-handle, [class*="drag-handle"], [data-sb-drag-handle], .ui-sortable [class*="grip"], [class*="sortable"] [class*="grip"], .ui-sortable .fa-grip-lines, .ui-sortable .fa-grip-vertical';
    /** Class names that say what state a control is in, which a description of the control must not carry (the classes that a chat gives its last message and a message that fades in or has reasoning are state too). */
    const STATE_CLASS = /^(?:ui-|jq|select2-hidden|is-|has-|active$|selected$|open$|opened$|closed$|visible$|hidden$|focus|hover|checked$|disabled$|current$|expanded$|collapsed$|loading$|dragging$|pressed$|ready$|last_mes$|last_swipe$|swipes_visible$|fade$|reasoning$|sb-mes-sized$)/;

    const els = [];
    const ids = new WeakMap();
    const reg = element => {
        let id = ids.get(element);
        if (id === undefined) {
            id = els.length;
            els.push(element);
            ids.set(element, id);
        }
        return id;
    };
    const text = element => (element.textContent || '').replace(/\s+/g, ' ').trim();
    const clip = (value, length = 70) => (value.length > length ? `${value.slice(0, length - 1)}…` : value);

    const nameOf = element => {
        const aria = element.getAttribute?.('aria-label');
        if (aria?.trim()) {
            return clip(aria.trim());
        }
        const labelled = element.getAttribute?.('aria-labelledby');
        if (labelled) {
            const joined = labelled.split(/\s+/).map(id => document.getElementById(id)).filter(Boolean).map(text).join(' ').trim();
            if (joined) {
                return clip(joined);
            }
        }
        if (element.labels?.length) {
            const joined = [...element.labels].map(text).join(' ').trim();
            if (joined) {
                return clip(joined);
            }
        }
        if (element instanceof HTMLInputElement && ['button', 'submit', 'reset'].includes(element.type) && element.value) {
            return clip(element.value);
        }
        const own = text(element);
        if (own) {
            return clip(own);
        }
        const alt = element.querySelector?.('img[alt]')?.getAttribute('alt');
        if (alt) {
            return clip(alt);
        }
        const title = element.getAttribute?.('title') || element.getAttribute?.('data-i18n') || element.getAttribute?.('placeholder');
        return title ? clip(title.trim()) : '';
    };
    const part = element => {
        let value = element.tagName.toLowerCase();
        if (element.id) {
            return `${value}#${element.id}`;
        }
        if (value === 'input') {
            value += `[type=${element.getAttribute('type') || 'text'}]`;
        }
        const classes = [...element.classList].filter(name => !STATE_CLASS.test(name)).slice(0, 2);
        return classes.length ? `${value}.${classes.join('.')}` : value;
    };
    const pathOf = element => {
        const segments = [];
        let node = element;
        for (let depth = 0; node && node !== document.body && depth < 3; depth++, node = node.parentElement) {
            segments.unshift(part(node));
            if (node.id) {
                break;
            }
        }
        return segments.join(' > ');
    };
    const describe = element => (element ? { id: reg(element), sel: pathOf(element), name: nameOf(element), role: element.getAttribute('role') || '', tag: element.tagName.toLowerCase() } : null);

    const kb = { els, reg, describe, nameOf, pathOf, root: null, sentinels: null, rest: new Map() };
    window.__kb = kb;

    const isVisible = element => {
        if (!element.isConnected || element.getClientRects().length === 0) {
            return false;
        }
        const style = getComputedStyle(element);
        if (style.visibility === 'hidden' || style.visibility === 'collapse') {
            return false;
        }
        // A control that sets its own `visibility: visible` inside a page that is hidden (`content-visibility`, a closed shell page) has boxes and is not drawn.
        if (typeof element.checkVisibility === 'function' && !element.checkVisibility()) {
            return false;
        }
        const box = element.getBoundingClientRect();
        if (box.width <= 0 && box.height <= 0) {
            return false;
        }
        return !(box.right < -50 || box.left > innerWidth + 50);
    };
    kb.isVisible = isVisible;
    kb.setRoot = element => { kb.root = element; };
    kb.rootVisible = () => Boolean(kb.root?.isConnected && isVisible(kb.root));
    kb.hasFocusInside = () => Boolean(document.activeElement && kb.root?.contains(document.activeElement));

    kb.placeSentinels = () => {
        kb.removeSentinels();
        const make = () => {
            const span = document.createElement('span');
            span.setAttribute(SENTINEL, '');
            span.tabIndex = 0;
            span.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;';
            return span;
        };
        const start = make();
        const end = make();
        kb.root.parentNode.insertBefore(start, kb.root);
        kb.root.parentNode.insertBefore(end, kb.root.nextSibling);
        kb.sentinels = { start, end };
    };
    kb.removeSentinels = () => {
        if (kb.sentinels) {
            kb.sentinels.start.remove();
            kb.sentinels.end.remove();
            kb.sentinels = null;
        }
    };
    kb.focusSentinel = which => {
        const target = kb.sentinels?.[which];
        if (!target) {
            return false;
        }
        target.focus();
        return document.activeElement === target;
    };

    /** Where the focus is, relative to the root and the sentinels. */
    kb.active = () => {
        const active = document.activeElement;
        if (!active || active === document.body || active === document.documentElement) {
            return { kind: 'body' };
        }
        if (active.hasAttribute(SENTINEL)) {
            return { kind: kb.sentinels?.start === active ? 'start' : 'end' };
        }
        const inside = kb.root?.contains(active) ?? false;
        return { kind: inside ? 'inside' : 'outside', id: reg(active), d: describe(active) };
    };

    // ---- Focus rings ------------------------------------------------------------------------------------------------
    const alphaOf = colour => {
        const slash = colour.match(/\/\s*([\d.]+%?)\s*\)$/);
        if (slash) {
            return slash[1].endsWith('%') ? parseFloat(slash[1]) / 100 : parseFloat(slash[1]);
        }
        const legacy = colour.match(/^rgba\(([^)]+)\)$/);
        if (legacy) {
            const parts = legacy[1].split(',');
            return parts.length > 3 ? parseFloat(parts[3]) : 1;
        }
        return colour === 'transparent' ? 0 : 1;
    };
    /** The ring-like shadows of a box-shadow value: no offset, no blur, a spread, a colour that shows. */
    const ringShadows = value => {
        if (!value || value === 'none') {
            return '';
        }
        const parts = [];
        let depth = 0;
        let current = '';
        for (const char of value) {
            if (char === '(') depth++;
            if (char === ')') depth--;
            if (char === ',' && depth === 0) {
                parts.push(current.trim());
                current = '';
            } else {
                current += char;
            }
        }
        parts.push(current.trim());
        return parts.filter(shadow => {
            const lengths = shadow.replace(/(?:rgba?|hsla?|color-mix|oklch|oklab|lab|lch|color)\([^)]*(?:\([^)]*\)[^)]*)*\)/g, ' ').match(/-?[\d.]+px/g) ?? [];
            const colour = shadow.match(/(?:rgba?|hsla?|color-mix|oklch|oklab|lab|lch|color)\(.*\)/)?.[0] ?? '';
            return lengths.length >= 4 && parseFloat(lengths[0]) === 0 && parseFloat(lengths[1]) === 0 && parseFloat(lengths[2]) === 0 && parseFloat(lengths[3]) > 0 && alphaOf(colour || 'rgb(0,0,0)') > 0;
        }).join(' | ');
    };
    const sigOf = element => {
        const style = getComputedStyle(element);
        const outline = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0 && alphaOf(style.outlineColor) > 0
            ? `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor} off ${style.outlineOffset}` : '';
        return { outline, shadow: ringShadows(style.boxShadow) };
    };
    const hiddenInput = element => {
        const style = getComputedStyle(element);
        const box = element.getBoundingClientRect();
        return parseFloat(style.opacity) < 0.1 || box.width <= 2 || box.height <= 2 || style.clip !== 'auto' || style.clipPath !== 'none';
    };
    /** The elements that may draw the ring of a stop: itself, five ancestors inside the root, and the siblings of a hidden input. */
    const carriersOf = element => {
        const found = [element];
        let node = element.parentElement;
        for (let depth = 0; node && node !== kb.root && node !== document.body && depth < 5; depth++, node = node.parentElement) {
            if (kb.root.contains(node)) {
                found.push(node);
            }
        }
        if (element.matches('input') && hiddenInput(element)) {
            for (const sibling of [element.nextElementSibling, element.previousElementSibling]) {
                if (sibling) {
                    found.push(sibling, ...sibling.querySelectorAll(':scope > *'));
                }
            }
        }
        return found;
    };
    const stopData = new Map();

    /** The ring signatures of every control that a walk may stop on, read while the focus is outside them (a walk's start). */
    kb.readRest = ids => {
        for (const id of ids) {
            const element = els[id];
            if (!element?.isConnected || element === document.activeElement) {
                continue;
            }
            for (const carrier of carriersOf(element)) {
                if (!kb.rest.has(carrier) && !carrier.contains(document.activeElement)) {
                    kb.rest.set(carrier, sigOf(carrier));
                }
            }
        }
    };

    /**
     * Called after a Tab. Without `withRing` it only says where the focus is. With it, it waits for the transitions that the focus started on the
     * control and its carriers, then reads their ring signatures.
     */
    kb.snapStop = async (withRing = true) => {
        const active = document.activeElement;
        if (!withRing || !active || active === document.body || active.hasAttribute(SENTINEL)) {
            return kb.active();
        }
        const carriers = kb.root.contains(active) ? carriersOf(active) : [active];
        await Promise.all(carriers.flatMap(carrier => carrier.getAnimations())
            .filter(animation => animation instanceof window.CSSTransition && animation.playState === 'running')
            .map(animation => animation.finished.catch(() => {})));
        const id = reg(active);
        if (kb.root.contains(active) && !stopData.has(id)) {
            stopData.set(id, {
                focusVisible: active.matches(':focus-visible'),
                carriers: carriers.map(carrier => ({ element: carrier, focused: sigOf(carrier) })),
            });
        }
        return kb.active();
    };
    kb.ringReport = () => [...stopData.entries()].map(([id, data]) => {
        const element = els[id];
        // A hidden native input (opacity 0, a pixel wide) draws nothing; its ring, if any, is not a second ring.
        const invisibleSelf = element.matches('input, select, textarea') && hiddenInput(element);
        let unknown = 0;
        let rings = 0;
        const shown = [];
        for (const carrier of data.carriers) {
            if (invisibleSelf && carrier.element === element) {
                continue;
            }
            const rest = kb.rest.get(carrier.element);
            if (rest === undefined || rest === null) {
                unknown++;
                continue;
            }
            const outlineNew = carrier.focused.outline && carrier.focused.outline !== rest.outline;
            const shadowNew = carrier.focused.shadow && carrier.focused.shadow !== rest.shadow;
            if (outlineNew || shadowNew) {
                rings += (outlineNew ? 1 : 0) + (shadowNew ? 1 : 0);
                shown.push(pathOf(carrier.element));
            }
        }
        return {
            id,
            d: describe(element),
            ringCount: rings,
            carriers: shown,
            unknown,
            focusVisible: data.focusVisible,
            textEntry: element.matches('input:not([type="button"], [type="submit"], [type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="file"]), textarea, [contenteditable=""], [contenteditable="true"]'),
        };
    });
    kb.clearRings = () => { stopData.clear(); kb.rest.clear(); };

    /**
     * Keeps an arrow key from swiping the last message while it is pressed. The app swipes on ArrowLeft and ArrowRight when the composer is empty and no
     * field has the focus (RossAscends-mods.js), a swipe takes as long as the page needs and draws the last message again, and whether a later key
     * finds a swipe allowed depends on that. Text in the composer stops the hotkey, and the audit does not read the composer.
     */
    let composerHeld = null;
    kb.holdSwipeKeys = on => {
        const composer = document.getElementById('send_textarea');
        if (on && composerHeld === null && composer instanceof HTMLTextAreaElement && composer.value === '') {
            composer.value = ' ';
            composerHeld = composer;
        } else if (!on && composerHeld !== null) {
            if (composerHeld.value === ' ') {
                composerHeld.value = '';
            }
            composerHeld = null;
        }
    };

    kb.focusId = id => {
        const element = els[id];
        if (!element?.isConnected) {
            return false;
        }
        element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        element.focus({ preventScroll: true });
        return document.activeElement === element;
    };
    kb.rectOf = id => {
        const box = els[id]?.getBoundingClientRect();
        return box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
    };

    // ---- Candidates: the controls that the walk must reach ------------------------------------------------------------
    const disabledLike = element => element.matches(':disabled') || Boolean(element.closest('.disabled, .not_focusable, [aria-disabled="true"], [disabled], fieldset:disabled'));
    kb.collect = () => {
        const root = kb.root;
        const list = [];
        const seen = new Set();
        for (const element of [root, ...root.querySelectorAll('*')]) {
            if (SKIP_TAGS.has(element.tagName.toUpperCase()) || (element.closest('svg') && element.tagName.toLowerCase() !== 'svg') || element.hasAttribute(SENTINEL)) {
                continue;
            }
            if (element === root && !element.matches(CONTROL) && !element.hasAttribute('tabindex')) {
                continue;
            }
            const style = getComputedStyle(element);
            let kind = null;
            if (element.matches(NATIVE)) {
                kind = 'native';
            } else if (element.matches(ROLE)) {
                kind = 'role';
            } else if (element.matches(CLASSES)) {
                kind = 'class';
            } else if (element.hasAttribute('tabindex')) {
                if (element.tabIndex >= 0) {
                    kind = 'tabindex';
                } else if (style.cursor === 'pointer' && element !== root && !element.matches('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="group"], [role="region"], [role="toolbar"], [role="tablist"], [role="grid"], [role="tree"], [role="presentation"], [role="none"], [role="list"], [role="tabpanel"]')) {
                    kind = 'tabindex-1';
                }
            } else if (style.cursor === 'pointer' && style.pointerEvents !== 'none') {
                const parentPointer = element.parentElement && getComputedStyle(element.parentElement).cursor === 'pointer' && root.contains(element.parentElement);
                const labelControl = element.tagName === 'LABEL' && element.control;
                const insideControl = element.parentElement?.closest(CONTROL) && root.contains(element.parentElement.closest(CONTROL));
                const holdsNative = element.querySelector(NATIVE);
                const empty = !text(element) && !element.querySelector('img, svg, i, canvas');
                if (!parentPointer && !labelControl && !insideControl && !holdsNative && !empty) {
                    kind = 'pointer';
                }
            }
            if (!kind || seen.has(element)) {
                continue;
            }
            // A role or class control inside a native control is part of it.
            if (kind !== 'native' && element.parentElement?.closest(NATIVE) && root.contains(element.parentElement.closest(NATIVE))) {
                continue;
            }
            if (!isVisible(element) || disabledLike(element)) {
                continue;
            }
            seen.add(element);
            list.push({
                ...describe(element),
                kind,
                native: kind === 'native',
                tabindexAttr: element.getAttribute('tabindex'),
                tabIndex: element.tabIndex,
                inert: Boolean(element.closest('[inert]')),
                radioGroup: element.matches('input[type="radio"]') ? `${element.form ? 'f' : ''}:${element.name}` : '',
            });
        }
        return list;
    };

    const depthOf = element => { let depth = 0; for (let node = element; node; node = node.parentElement) depth++; return depth; };
    const commonDepth = (a, b) => { let node = a; while (node && !node.contains(b)) node = node.parentElement; return node ? depthOf(node) : 0; };
    const sameKind = (a, b) => a.tagName === b.tagName && (a.classList[0] ?? '') === (b.classList[0] ?? '') && (a.getAttribute('role') ?? '') === (b.getAttribute('role') ?? '');
    /** Arrow-key groups: for each unreached control, the reached stop that is closest to it in the tree and of its kind. */
    kb.arrowGroups = (reachedIds, unreachedIds) => {
        const reached = reachedIds.map(stopId => els[stopId]).filter(Boolean);
        const groups = [];
        const assigned = new Set();
        for (const id of unreachedIds) {
            if (assigned.has(id)) {
                continue;
            }
            const element = els[id];
            const stops = reached.filter(stop => !stop.matches(FORM_VALUE) && stop !== element && !element.contains(stop));
            const score = stop => commonDepth(stop, element) * 100 + (sameKind(stop, element) ? 50 : 0) - Math.min(40, Math.abs(stop.getBoundingClientRect().top - element.getBoundingClientRect().top) / 50);
            const ranked = stops.sort((x, y) => score(y) - score(x));
            const anchor = ranked[0];
            if (!anchor || commonDepth(anchor, element) <= depthOf(kb.root) - 1) {
                groups.push({ anchor: null, anchors: [], container: null, members: [id] });
                assigned.add(id);
                continue;
            }
            let container = element;
            while (container && !container.contains(anchor)) container = container.parentElement;
            const members = unreachedIds.filter(other => !assigned.has(other) && container.contains(els[other]));
            members.forEach(member => assigned.add(member));
            // A row and the controls inside it are stops of one list, and the arrow keys act on the row, not on a button in it: the three nearest stops are tried.
            // The first anchor of the kind of the control (the grip of another row, for a grip): a roving list moves between its own handles, and
            // the label field of the same row, which is nearer in the tree, does not use the arrow keys for that.
            const inContainer = ranked.filter(stop => container.contains(stop));
            const alike = inContainer.filter(stop => sameKind(stop, element)).slice(0, 1);
            const anchors = [...new Set([...alike, ...inContainer.slice(0, 3)])];
            groups.push({ anchor: reg(anchor), anchors: anchors.map(stop => reg(stop)), container: reg(container), members, anchorSel: pathOf(anchor) });
        }
        return groups;
    };
    /** The ids of `ids` that sit inside an element of `holderIds` (not the element itself). */
    kb.insideAny = (ids, holderIds) => ids.filter(id => holderIds.some(holder => holder !== id && els[holder]?.contains(els[id])));
    /**
     * Visually hidden native controls whose row holds a reached stop: the row's visible control stands in for them. The check box of a list in
     * selection mode is the same: it is a pointer target of the toggle that its row's own control (a cell, a row) answers to Return and Space,
     * and `tabindex="-1"` keeps it from being a second stop of one toggle. A grip is the pointer target of a move that the row's own keys make
     * (Alt+Down and Alt+Up); the drag check judges those keys on the row, and a grip with no route is a gap there.
     */
    kb.proxied = (ids, reachedIds) => ids.filter(id => {
        const element = els[id];
        if (!hiddenInput(element) && !element.matches(`.sb-selection-check, ${GRIPS}`)) {
            return false;
        }
        let node = element.parentElement;
        for (let depth = 0; node && depth < 3 && node !== kb.root; depth++, node = node.parentElement) {
            if (reachedIds.some(stop => stop !== id && node.contains(els[stop]))) {
                return true;
            }
        }
        return false;
    });
    /**
     * The item of a transcript that each control is in: pairs of a control id and the id of its item, for the controls that sit inside one. The transcript is one Tab stop; a message's own buttons are reached by Tab once the message has the focus, and by its menu.
     */
    kb.transcriptItemsOf = ids => ids.flatMap(id => {
        // An item is a direct child of the `feed` or `log` that holds the transcript: a message (`article`) or a line between messages (`group`).
        let item = els[id];
        while (item?.parentElement && !['feed', 'log'].includes(item.parentElement.getAttribute('role') ?? '')) {
            item = item.parentElement;
        }
        return item?.parentElement && item !== els[id] && kb.root.contains(item) ? [[id, reg(item)]] : [];
    });
    /** The id of the control that has the focus when it is inside the item (and is not the item), else null. */
    kb.focusWithin = itemId => {
        const active = document.activeElement;
        return active && active !== els[itemId] && els[itemId]?.contains(active) ? reg(active) : null;
    };
    /** The labels of the rows of an open action menu, sheet or popover. */
    kb.menuLabels = () => [...document.querySelectorAll('.sb-action-menu [role^="menuitem"], .sb-action-popover button, .sb-action-sheet button')]
        .filter(isVisible).map(item => nameOf(item).toLowerCase()).filter(Boolean);
    /** After one arrow step landed on `landedId`, the members of its group that share the container of the landing spot. */
    kb.rovingPeers = (landedId, members) => {
        const landed = els[landedId];
        const group = landed.closest(GROUP_ROLES) || landed.parentElement;
        return members.filter(member => els[member] === landed || (group.contains(els[member]) && els[member].tabIndex === -1));
    };
    kb.activeDescendant = () => {
        const id = document.activeElement?.getAttribute?.('aria-activedescendant');
        const target = id ? document.getElementById(id) : null;
        return target ? reg(target) : null;
    };
    kb.stopsInfo = ids => ids.map(id => {
        const element = els[id];
        return { id, ...describe(element), native: element.matches(NATIVE) };
    });

    // ---- Overlays ---------------------------------------------------------------------------------------------------------
    const OVERLAY = '[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"], dialog[open], [popover]:popover-open, [class*="popover"], [class*="-menu"], [class*="_menu"], [class*="sheet"], [class*="dropdown"], .select2-dropdown, .ui-menu, .ui-autocomplete';
    const NOT_OVERLAY = 'button, a, input, select, textarea, [role="button"], [role="menuitem"], [role="option"], svg, i, .menu_button, .right_menu_button, [class*="icon"], .mes_img_controls, [data-kbp-sentinel]';
    kb.overlays = () => {
        const found = new Set([...document.querySelectorAll(OVERLAY)].filter(element => !element.matches(NOT_OVERLAY)));
        // A floating box that the class names do not give away: fixed or positioned above the page, of some size.
        for (const element of document.body.querySelectorAll('*')) {
            if (found.has(element) || element.matches(NOT_OVERLAY)) {
                continue;
            }
            const style = getComputedStyle(element);
            if ((style.position === 'fixed' || (style.position === 'absolute' && style.zIndex !== 'auto' && parseInt(style.zIndex, 10) > 0)) && style.display !== 'none') {
                found.add(element);
            }
        }
        const pageSized = element => {
            const box = element.getBoundingClientRect();
            return box.width >= innerWidth * 0.85 && box.height >= innerHeight * 0.85 && !element.matches('dialog[open], [role="dialog"], [role="alertdialog"], [class*="sheet"], .popup');
        };
        return [...found]
            .filter(element => isVisible(element) && !pageSized(element) && element.getBoundingClientRect().width > 30 && element.getBoundingClientRect().height > 20
                && getComputedStyle(element).pointerEvents !== 'none' && parseFloat(getComputedStyle(element).opacity) > 0.05)
            .map(element => ({ id: reg(element), sel: pathOf(element) }));
    };

    kb.stateOf = id => {
        const element = els[id];
        if (!element?.isConnected) {
            return 'gone';
        }
        return JSON.stringify([
            element.getAttribute('aria-expanded'), element.getAttribute('aria-checked'), element.getAttribute('aria-pressed'), element.getAttribute('aria-selected'),
            element.checked, element.value, element.getAttribute('class'), element.open, element.closest('[aria-expanded]')?.getAttribute('aria-expanded'),
        ]);
    };

    let mutations = 0;
    new MutationObserver(records => { mutations += records.length; }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    kb.mutations = () => mutations;
    /** Resolves when the page has changed nothing for `quiet` ms, or after `limit` ms: a count of changes then says what a key or a click did and not what the page was still doing. */
    kb.mutationsQuiet = (quiet, limit) => new Promise(resolve => {
        const start = performance.now();
        let seen = mutations;
        let since = start;
        const tick = () => {
            const now = performance.now();
            if (mutations !== seen) {
                seen = mutations;
                since = now;
            }
            if (now - since >= quiet || now - start >= limit) {
                resolve();
            } else {
                setTimeout(tick, 50);
            }
        };
        tick();
    });

    kb.beginMeasure = id => {
        window.__kbActions.length = 0;
        window.__kbCtx.lastKey = null;
        kb.measure = { id, state: kb.stateOf(id), overlays: kb.overlays().map(overlay => overlay.id), mutations, activeBefore: document.activeElement };
    };
    kb.endMeasure = () => {
        const { id, state, overlays, mutations: before, activeBefore } = kb.measure;
        const element = els[id];
        const clicks = window.__kbActions.filter(action => action.kind === 'click' && element && action.target instanceof Node && (element.contains(action.target) || (action.target.contains?.(element) && action.target !== document.body))).length;
        const added = kb.overlays().filter(overlay => !overlays.includes(overlay.id));
        return {
            clicks,
            stateChanged: kb.stateOf(id) !== state,
            overlayDelta: added.length,
            keyHandled: Boolean(window.__kbCtx.lastKey?.defaultPrevented),
            focusMoved: document.activeElement !== activeBefore,
            mutations: mutations - before,
            rootVisible: kb.rootVisible(),
        };
    };

    // ---- Samples for the activation probe -----------------------------------------------------------------------------------
    const UNSAFE = /\b(delet|remov|reset|clear|restor|import|install|updat|log ?out|sign ?out|send|trash|eras|wip|discard|purg|revok|disconnect|reconnect|save|apply|submit|upload|generat|regenerat|continue|stop|abort|export|download|close|cancel|back|ok|confirm|yes|no|done|create|new|add|duplicat|renam|edit|favorit|star|pin|archiv|mov|swap|convert|bulk|select all|merge|retry|refresh|sync|fetch|test|connect|login|log in|start|run|execut|translat|summar|impersonat|swipe|copy|paste|cut|print|share|exit|quit|logout|shutdown|restart|kill|reload|unlink|detach|forget|replace|overwrite|next|skip|finish|begin|get started|launch|proceed|later|dismiss)/i;
    kb.pickSamples = (menuFamily = false) => {
        const out = { a: null, b: null, c: null };
        // A group container or a splitter takes the focus to hold its arrow keys, and Return and Space do nothing on it. A message of a transcript
        // is the same: it takes the focus to hold the arrows, and its Return is the shortcut for Edit; the buttons in it are what the audit samples.
        // A grip that takes the focus holds the move keys of its row (Alt+Down, Alt+Up) and activates nothing.
        const NOT_ACTIVATED = `[role="article"], ${GRIPS}, .ui-sortable, [class*="sortable"], [role="list"], [role="listbox"], [role="menu"], [role="group"], [role="grid"], [role="tree"], [role="toolbar"], [role="tablist"], [role="separator"], [role="slider"], [role="scrollbar"], [role="spinbutton"], [role="textbox"], [role="searchbox"], [role="combobox"], input[type="range"], input[type="text"], input[type="search"], input[type="number"], input[type="password"], input[type="email"], input[type="url"], textarea, select`;
        // A focusable scroll region (a log, a preview) takes the focus so that the arrow keys scroll it, and Return and Space do nothing on it.
        const scrollRegion = element => element.matches('pre, [role="log"]') || (['auto', 'scroll'].includes(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight + 1);
        const safe = element => {
            const name = nameOf(element);
            return !UNSAFE.test(name) && !element.matches(NOT_ACTIVATED) && !scrollRegion(element) && !element.matches('[data-response], .popup-controls *, .sb-dialog__responses *, [class*="danger"], [class*="destructive"], [class*="delete"], [class*="trash"], [class*="remove"]');
        };
        const stops = kb.collect().map(candidate => els[candidate.id]).filter(element => element.tabIndex >= 0 && !element.closest('[inert]'));
        const rank = element => {
            if (element.matches('[role="tab"]')) return 1;
            if (element.matches('summary, [aria-expanded], .inline-drawer-toggle')) return 2;
            if (element.matches('[role="switch"], input[type="checkbox"]')) return 3;
            if (element.matches('[aria-haspopup]')) return 4;
            return 9;
        };
        const candidates = stops.filter(safe).filter(element => !menuFamily || element.matches('[aria-haspopup], [aria-expanded]')).filter(element => !element.closest('[role="menu"], .sb-menu') || element.matches('[aria-haspopup], [aria-expanded]'));
        candidates.sort((a, b) => rank(a) - rank(b));
        const first = candidates.find(element => rank(element) < 9) ?? candidates.find(element => element.matches('button, [role="button"], .menu_button, a[href]'));
        const kindOf = element => ({ ...describe(element), rank: rank(element), native: element.matches('button, a[href], summary, input'), link: element.matches('a[href]'), toggle: element.matches('[role="switch"], [role="checkbox"], input[type="checkbox"]') });
        if (first) {
            out.a = kindOf(first);
        }
        const nonNativeList = candidates.filter(element => element !== first && !element.matches('button, a[href], summary, input, select, textarea') && element.hasAttribute('tabindex') && element.tabIndex >= 0);
        const nonNative = nonNativeList[0];
        if (nonNative) {
            out.b = kindOf(nonNative);
        }
        const other = nonNativeList.find(element => element !== nonNative && part(element) !== part(nonNative ?? element));
        if (other) {
            out.c = kindOf(other);
        }
        return out;
    };

    // ---- Context menus ------------------------------------------------------------------------------------------------------
    const ROWISH = '[role="row"], [role="option"], [role="listitem"], li, tr, .ds-row, .ds-entity-row, [class*="-row"], [class*="_row"], [class*="__row"], .group_select, .character_select, .mes, .select_chat_block, .bg_example, [class*="-card"], [class*="_card"]';
    // The list of a Manage window matches ROWISH through its `__rows` class. From six rows on it is taller than a row can be (the limit below), and
    // it would hide every row in it from the walk, so the walk looks through such a list to the rows. A shorter list is the target itself.
    const MAX_ROW_HEIGHT = 280;
    const isTallRowList = element => element.matches('.sb-manage-list__rows') && element.getBoundingClientRect().height > MAX_ROW_HEIGHT;
    kb.ctxTargets = () => {
        const targets = [];
        const kinds = new Set();
        for (const element of kb.root.querySelectorAll(ROWISH)) {
            if (isTallRowList(element)) {
                continue;
            }
            const box = element.getBoundingClientRect();
            if (!isVisible(element) || !/^(DIV|LI|TR|A|BUTTON|ARTICLE|SECTION|LABEL)$/.test(element.tagName) || box.width * box.height < 400 || box.height > MAX_ROW_HEIGHT || box.width < 40 || element.closest('[inert]') || element.matches('.ds-row-text, .ds-row-suffix, [class*="__text"], [class*="__suffix"]')) {
                continue;
            }
            // Only the outermost row counts, and not a list that a message's own text holds.
            let outer = element.parentElement?.closest(ROWISH);
            while (outer && isTallRowList(outer)) {
                outer = outer.parentElement?.closest(ROWISH);
            }
            if ((outer && kb.root.contains(outer)) || element.closest('.mes_text, [class*="message-text"], [class*="message-body"], .markdown, [contenteditable]')) {
                continue;
            }
            const kind = part(element);
            if (kinds.has(kind) || targets.some(other => other.contains(element) || element.contains(other))) {
                continue;
            }
            kinds.add(kind);
            targets.push(element);
            if (targets.length >= 3) {
                break;
            }
        }
        return targets.map(element => {
            const focusable = element.tabIndex >= 0 ? element : [...element.querySelectorAll('*')].find(child => child.tabIndex >= 0 && isVisible(child) && !child.matches(':disabled'));
            const box = element.getBoundingClientRect();
            const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
            return {
                ...describe(element),
                focusId: focusable ? reg(focusable) : null,
                point: { x: box.x + box.width / 2, y: box.y + box.height / 2 },
                covered: !(hit && (element.contains(hit) || hit.contains(element))),
            };
        });
    };
    kb.lastContext = () => {
        const event = window.__kbCtx.lastContext;
        window.__kbCtx.lastContext = null;
        return event ? { prevented: event.defaultPrevented } : null;
    };
    kb.lastKey = () => {
        const event = window.__kbCtx.lastKey;
        window.__kbCtx.lastKey = null;
        return event ? { key: event.key, prevented: event.defaultPrevented } : null;
    };

    // ---- Drag ---------------------------------------------------------------------------------------------------------------
    /** The sortable rows and the handles of a root: what a pointer drags, which the keyboard must be able to move. */
    kb.dragTargets = () => {
        // A grip icon is a handle only inside a sortable list (the icon picker holds a "grip-lines" glyph that nothing drags).
        const HANDLES = '[draggable="true"], .ui-sortable-handle, .drag-handle, [class*="drag-handle"], [data-sb-drag-handle], [aria-roledescription*="sort" i], .ui-sortable [class*="grip"], [class*="sortable"] [class*="grip"], .ui-sortable .fa-grip-lines, .ui-sortable .fa-grip-vertical';
        const rows = [];
        const add = (row, handle) => {
            // A list whose sorting is switched off (jQuery UI's disabled sortable, the locked sampler orders, the World Info entries that are ordered by a field) is not dragged.
            if (row?.closest('.ui-sortable-disabled, [aria-disabled="true"]')) {
                return;
            }
            // A template is not rendered, and a row that is the root or holds it is the surface itself.
            if (!row || handle?.matches('template') || row === kb.root || row.contains(kb.root) || row === handle || rows.some(item => item.row === row) || row.matches('template, [class*="header"], header, h1, h2, h3, summary') || !isVisible(row)) {
                return;
            }
            if (rows.some(item => item.row.parentElement === row.parentElement)) {
                return;
            }
            rows.push({ row, handle });
        };
        for (const handle of kb.root.querySelectorAll(HANDLES)) {
            add(handle.parentElement?.closest('.ds-entity-row, li, tr, [data-id], .qr--ctxItem, .qr--set-item, [draggable="true"], [class*="-row"]:not([class*="__"])') ?? handle, handle);
        }
        // The rows of the Conversation list move by pointer between its sections and within one.
        for (const section of kb.root.querySelectorAll('[data-section]')) {
            add([...section.querySelectorAll('.sb-conversation-list-row')].find(isVisible), null);
        }
        for (const container of kb.root.querySelectorAll('.ui-sortable, [class*="sortable"]')) {
            // A container whose name only says "sortable" counts when its rows carry a handle: a list that is ordered by a field is not dragged.
            if (!container.matches('.ui-sortable') && !container.querySelector(HANDLES)) {
                continue;
            }
            add([...container.children].find(child => isVisible(child) && !child.matches('[class*="header"], header, h1, h2, h3')), null);
        }
        return rows.slice(0, 4).map(({ row, handle }) => {
            const focusables = [handle, row, ...row.querySelectorAll('*')].filter(element => element && element.tabIndex >= 0 && isVisible(element) && !element.matches(':disabled'));
            // A row of a roving list has tabindex=-1 and takes the focus by script: the arrow keys reach it, and its keys are on the row, so the row is
            // pressed before a control inside it (a key on a check box in the row is the check box's).
            const scriptFocus = row.tabIndex === -1 && row.hasAttribute('tabindex') ? row : [...row.querySelectorAll('[tabindex="-1"]')].find(isVisible) ?? null;
            const target = handle && handle.tabIndex >= 0 ? handle : row.tabIndex >= 0 ? row : row === scriptFocus ? row : focusables[0] ?? null;
            return {
                row: describe(row),
                handle: handle ? describe(handle) : null,
                focusId: target ? reg(target) : scriptFocus ? reg(scriptFocus) : null,
                // The rows that it could move past: siblings of its own kind (a list that ends in an "add" row has one movable row if it has one entry).
                siblings: [...row.parentElement.children].filter(child => isVisible(child) && sameKind(child, row)).length,
            };
        });
    };
    /** The control that opens the menu of a row (its actions button), as a focusable id, or null. */
    kb.rowMenuTrigger = id => {
        const row = els[id];
        const trigger = [...row.querySelectorAll('button, [role="button"], [tabindex="0"]')].find(element => isVisible(element) && element.tabIndex >= 0
            && (element.hasAttribute('aria-haspopup') || /actions|menu|more/i.test(`${element.getAttribute('aria-label') ?? ''} ${element.className}`)));
        return trigger ? reg(trigger) : null;
    };
    /** Whether an open menu holds a move that reorders the row: Move Up, Move Down, Move to Top or Move to Bottom. */
    kb.menuHasMove = () => [...document.querySelectorAll('.sb-action-menu [role^="menuitem"], .sb-action-popover button, .sb-action-sheet button')]
        .some(item => isVisible(item) && /^move (up|down|to top|to bottom)\b/i.test(text(item)));
    /**
     * What a row of a list looks like to someone who reads its order: its id, its text, and the values of its fields. A row whose label is an
     * input value (a Quick Reply, a logit bias entry) has no text, so a move of such rows shows only in the values.
     */
    kb.orderOf = id => {
        const row = els[id];
        // The rows of a list in sections move between the sections, and the list is drawn again when one moves, so the row that was pressed may be a
        // node that is gone: the order of such a list is that of every section, read from the surface.
        if (row?.closest('[data-section]')) {
            return [...kb.root.querySelectorAll('[data-section]')].map(section => `${section.getAttribute('data-section')}>${[...section.children].map(child => clip(text(child), 25)).join('|')}`).join('\n');
        }
        const parent = row?.parentElement;
        const values = child => [...child.querySelectorAll('input, textarea, select')].map(field => (field.type === 'checkbox' || field.type === 'radio' ? String(field.checked) : clip(field.value ?? '', 25))).join(',');
        return parent ? [...parent.children].map(child => `${child.id}|${clip(text(child), 25)}|${values(child)}`).join('\n') : '';
    };
}
