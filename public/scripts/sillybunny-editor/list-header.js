/**
 * @typedef {object} HeaderAction
 * @property {string} id
 * @property {string} label
 * @property {string} icon Font Awesome icon name without the fa- prefix.
 * @property {(trigger: HTMLButtonElement) => void} onActivate
 * @property {boolean} [menu=false]
 * @property {boolean} [toggle=false]
 * @property {boolean} [pressed=false]
 * @property {number} [overflowPriority]
 * @property {HeaderAction} [main] Main action of a split menu button. The two parts fold together.
 * @property {string} [className] Extra classes for this action's button.
 */

function createSplitButton(main, dropdown, cleanups) {
    const group = document.createElement('span');
    group.className = 'sb-split-button';
    group.append(main, dropdown);
    const onKey = event => {
        if (event.key !== 'ArrowDown' || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        dropdown.click();
    };
    dropdown.addEventListener('keydown', onKey);
    cleanups.push(() => dropdown.removeEventListener('keydown', onKey));
    return group;
}

/**
 * Shows or folds a header control. A control that folds while it holds the focus would drop the focus to the page, so the focus
 * moves to `menu`, the ⋮ button that now offers the control.
 */
export function foldHeaderControl(control, folded, menu) {
    if (control.hidden === folded) return;
    const focused = folded && control.contains(document.activeElement);
    control.hidden = folded;
    if (focused) menu.focus({ preventScroll: true });
}

/**
 * The width of the name in one line. A wider subtitle stretches the title's box, so `scrollWidth` is the width of the name only while the
 * name is cut, and the text itself is measured otherwise. A window opens scaled down, and the box is scaled with its text, so the ratio of
 * the two does not depend on the animation.
 */
function textWidth(title) {
    if (title.scrollWidth > title.clientWidth) return title.scrollWidth;
    const box = title.getBoundingClientRect().width;
    if (!box) return 0;
    const range = document.createRange();
    range.selectNodeContents(title);
    return range.getBoundingClientRect().width / box * title.offsetWidth;
}

/**
 * The width that the bar's item for `title` needs to show the whole name: the name's natural width, and the padding, borders and
 * row siblings (a chevron) on the way up to the bar. None of them depends on the room that the item gets.
 */
function nameWidth(bar, title) {
    const px = value => parseFloat(value) || 0;
    // Widths of boxes are whole numbers of pixels, and a name that is a fraction wider would still end in an ellipsis.
    let width = textWidth(title) + 1;
    for (let node = title; node.parentElement && node.parentElement !== bar; node = node.parentElement) {
        const style = getComputedStyle(node.parentElement);
        width += px(style.paddingLeft) + px(style.paddingRight) + px(style.borderLeftWidth) + px(style.borderRightWidth);
        if (!style.display.endsWith('flex') || style.flexDirection.startsWith('column')) continue;
        for (const sibling of node.parentElement.children) {
            if (sibling !== node && sibling.getClientRects().length) width += sibling.getBoundingClientRect().width + px(style.columnGap);
        }
    }
    return width;
}

/**
 * Folds `button` while the bar cannot hold the whole name in `title` beside every control. The need comes from the name's natural
 * width, the other controls and the width that the button has while it is shown, so a fit cannot undo the one before it.
 * @param {object} options
 * @param {HTMLElement} options.bar
 * @param {HTMLElement} options.button The button that folds, or the split button that folds as one.
 * @param {HTMLElement[]} options.controls The bar's other controls. The first one's width stands for that of a `button` that was never shown.
 * @param {HTMLElement} options.title The element that holds the name. A change of its text or of the text size fits again.
 * @param {HTMLElement} options.menu The ⋮ button that offers the folded button.
 * @returns {() => void} Stops watching.
 */
export function watchHeaderButton({ bar, button, controls, title, menu }) {
    if (typeof ResizeObserver !== 'function') return () => {};
    const row = button.parentElement;
    const widths = new Map();
    let room = 0;
    const fit = () => {
        const unit = widths.get(button) || widths.get(controls[0]);
        if (!room || !unit) return;
        const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
        const others = controls.reduce((sum, control) => {
            const width = widths.get(control);
            return width ? sum + width + gap : sum;
        }, 0);
        // Two more gaps: after the title's item and after the spacer of a list header, or the two column gaps of a dialog header.
        const folded = nameWidth(bar, title) + others + unit + 2 * gap > room;
        foldHeaderControl(button, folded, menu);
    };
    const observer = new ResizeObserver(entries => {
        for (const entry of entries) {
            if (entry.target === bar) room = entry.contentRect.width;
            else if (entry.target !== title) {
                const width = entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width;
                if (width || entry.target !== button) widths.set(entry.target, width);
            }
        }
        fit();
    });
    const textObserver = new MutationObserver(fit);
    observer.observe(bar);
    observer.observe(title);
    for (const control of [button, ...controls]) observer.observe(control, { box: 'border-box' });
    textObserver.observe(title, { childList: true, characterData: true, subtree: true });
    return () => {
        observer.disconnect();
        textObserver.disconnect();
    };
}

export function foldedHeaderItems(button, trigger, open) {
    if (!button.hidden) return [];
    return [{ label: button.title, icon: button.querySelector('i').className, disabled: button.disabled, onSelect: () => open(trigger) }];
}

/**
 * @typedef {object} HeaderTitleButton
 * @property {string} label What the button does: its tooltip, and the end of its accessible name, which starts with the text the button shows.
 * @property {(trigger: HTMLButtonElement) => void} onActivate
 * @property {string} [className] Extra classes for the button.
 */

/**
 * Creates a list header with caller-owned actions and overflow policy.
 * With `titleButton` the titles and a chevron sit inside one button that opens a picker.
 * @param {object} options
 * @param {string} options.title
 * @param {string} [options.subtitle]
 * @param {HeaderAction[]} [options.actions=[]]
 * @param {string} [options.className]
 * @param {HeaderTitleButton} [options.titleButton]
 * @param {string} [options.titleClassName]
 * @param {string} [options.subtitleClassName]
 * @param {HTMLElement[]} [options.titleBadges] Small state badges shown after the title; the caller shows and hides them. Not with `titleButton`.
 * @returns {{ element: HTMLElement, titleButton: HTMLButtonElement|null, setTitle: (text: string) => void,
 *   setSubtitle: (text: string) => void, setSubtitleHidden: (hidden: boolean) => void,
 *   button: (id: string) => HTMLButtonElement|null,
 *   setOverflowed: (ids: string[], menu: HTMLElement) => void, destroy: () => void }}
 */
export function createListHeader({
    title, subtitle = '', actions = [], className = '', titleButton: titleButtonOptions = null, titleClassName = '', subtitleClassName = '', titleBadges = [],
}) {
    const element = document.createElement('header');
    element.className = ['sb-list-header', className].filter(Boolean).join(' ');
    const titles = document.createElement('div');
    titles.className = 'sb-list-header__titles';
    const titleElement = document.createElement('span');
    titleElement.className = ['sb-list-header__title', titleClassName].filter(Boolean).join(' ');
    titleElement.textContent = title;
    const subtitleElement = document.createElement('span');
    subtitleElement.className = ['sb-list-header__subtitle', subtitleClassName].filter(Boolean).join(' ');
    subtitleElement.textContent = subtitle;
    // Block spans give no space in their text, so axe reads the title and subtitle of a button as one word ("Book3 entries") and finds it missing from the name.
    if (titleButtonOptions) titles.append(titleElement, document.createTextNode(' '), subtitleElement);
    else if (titleBadges.length) {
        // The badges follow the title on its own line; the title shortens first and the badges keep their size.
        const titleRow = document.createElement('div');
        titleRow.className = 'sb-list-header__lead';
        titleRow.append(titleElement, ...titleBadges);
        titles.append(titleRow, subtitleElement);
    } else titles.append(titleElement, subtitleElement);
    const spacer = document.createElement('span');
    spacer.className = 'sb-list-header__spacer';
    spacer.setAttribute('aria-hidden', 'true');
    const cleanups = [];
    let titleButton = null;
    if (titleButtonOptions) {
        titleButton = document.createElement('button');
        titleButton.type = 'button';
        titleButton.className = ['sb-list-header__title-button', titleButtonOptions.className].filter(Boolean).join(' ');
        titleButton.title = titleButtonOptions.label;
        titleButton.setAttribute('aria-haspopup', 'dialog');
        titleButton.setAttribute('aria-expanded', 'false');
        const chevron = document.createElement('i');
        chevron.className = 'fa-solid fa-chevron-down';
        chevron.setAttribute('aria-hidden', 'true');
        titleButton.append(titles, chevron);
        const onTitleClick = () => titleButtonOptions.onActivate(titleButton);
        titleButton.addEventListener('click', onTitleClick);
        cleanups.push(() => titleButton.removeEventListener('click', onTitleClick));
    }
    element.append(titleButton ?? titles, spacer);

    // Label in Name: the name has to contain all the text the button shows, so it starts with the titles and ends with what the button does.
    const nameTitleButton = () => {
        if (!titleButton) return;
        const shown = [titleElement, subtitleElement].filter(node => !node.hidden).map(node => node.textContent.trim()).filter(Boolean).join(' ');
        titleButton.setAttribute('aria-label', shown ? `${shown}, ${titleButtonOptions.label}` : titleButtonOptions.label);
    };
    nameTitleButton();

    const buttons = new Map();
    function createButton(action) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = ['sb-list-header__button', 'sb-header-icon-button', action.className].filter(Boolean).join(' ');
        button.dataset.actionId = action.id;
        button.setAttribute('aria-label', action.label);
        button.title = action.label;
        const icon = document.createElement('i');
        icon.className = `fa-solid fa-${action.icon}`;
        icon.setAttribute('aria-hidden', 'true');
        button.append(icon);
        if (action.menu) {
            button.setAttribute('aria-haspopup', 'menu');
            button.setAttribute('aria-expanded', 'false');
        }
        if (action.toggle) button.setAttribute('aria-pressed', String(Boolean(action.pressed)));
        const onClick = () => action.onActivate(button);
        button.addEventListener('click', onClick);
        cleanups.push(() => button.removeEventListener('click', onClick));
        buttons.set(action.id, button);
        return button;
    }
    const controls = new Map();
    for (const action of actions) {
        const button = createButton(action);
        const control = action.main ? createSplitButton(createButton(action.main), button, cleanups) : button;
        if (action.overflowPriority !== undefined) {
            control.dataset.overflowPriority = String(action.overflowPriority);
            control.dataset.overflowId = action.id;
        }
        controls.set(action.id, control);
        element.append(control);
    }

    return {
        element,
        titleButton,
        setTitle(text) {
            if (titleElement.textContent !== text) titleElement.textContent = text;
            nameTitleButton();
        },
        setSubtitle(text) {
            if (subtitleElement.textContent !== text) subtitleElement.textContent = text;
            nameTitleButton();
        },
        setSubtitleHidden(hidden) {
            subtitleElement.hidden = hidden;
            nameTitleButton();
        },
        button: id => buttons.get(id) ?? null,
        setOverflowed(ids, menu) {
            const overflowed = new Set(ids);
            for (const [id, control] of controls) foldHeaderControl(control, overflowed.has(id), menu);
        },
        destroy() {
            for (const cleanup of cleanups) cleanup();
            cleanups.length = 0;
        },
    };
}
