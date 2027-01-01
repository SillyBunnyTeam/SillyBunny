import { animateIn, MOTION_FAST } from '../sillybunny-motion.js';
import { blockUpstreamDrawerClose } from '../sillybunny-sheet.js';
import { hostOverlayLayer } from './overlay-host.js';

let openDropdown = null;

/**
 * Makes a button the trigger of a compact listbox for one editor property: a press or an arrow key on the button opens
 * the list beside it. Use `openPicker` for a choice that needs a search field or a sheet on a phone.
 *
 * The editor keeps what differs between editors: how a stored value matches an option,
 * the label of an option, and the write. `labelOf` runs each time the list opens, so a label follows the language
 * that is loaded then.
 *
 * @param {object} config
 * @param {HTMLButtonElement} config.trigger
 * @param {string} config.id The id of the list; an option gets this id with its index.
 * @param {string} config.label The accessible name of the list.
 * @param {'wi'|'persona'} config.editor The theme and the editor select the list by editor name.
 * @param {Array<{ value: * }>} config.options
 * @param {(option: object) => string} config.labelOf
 * @param {() => *} config.getValue The stored value, read at attach and when the list opens.
 * @param {(optionValue: *, value: *) => boolean} config.matches
 * @param {(value: *) => void} config.onSelect Writes the value of the option that the user chose.
 * @param {(value: *, option: (object|undefined)) => void} config.renderValue Shows a value on the trigger; the option is undefined when no option matches.
 * @returns {{ setValue: (value: *) => void, close: (restoreFocus?: boolean) => void, destroy: () => void }}
 */
export function attachPropertyDropdown({ trigger, id, label, editor, options, labelOf, getValue, matches, onSelect, renderValue }) {
    const close = (restoreFocus = false) => {
        const state = openDropdown;
        if (!state || state.trigger !== trigger) return;
        openDropdown = null;
        document.removeEventListener('pointerdown', state.onPointerdown, true);
        trigger.setAttribute('aria-expanded', 'false');
        trigger.removeAttribute('aria-controls');
        state.node.remove();
        if (restoreFocus && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
    const setValue = value => renderValue(value, options.find(option => matches(option.value, value)));
    const open = () => {
        if (openDropdown?.trigger === trigger) return close(true);
        openDropdown?.close();
        if (!options.length) return;
        const node = document.createElement('div');
        node.className = `sb-${editor}-property-popover`;
        node.id = id;
        node.setAttribute('role', 'listbox');
        node.setAttribute('aria-label', label);
        node.tabIndex = 0;
        let active = Math.max(0, options.findIndex(option => matches(option.value, getValue())));
        const items = options.map((option, index) => {
            const item = document.createElement('div');
            item.className = `sb-${editor}-property-option`;
            item.id = `${id}-${index}`;
            item.setAttribute('role', 'option');
            item.setAttribute('aria-selected', String(index === active));
            const check = document.createElement('i');
            check.className = 'fa-solid fa-check';
            check.setAttribute('aria-hidden', 'true');
            item.append(check, Object.assign(document.createElement('span'), { textContent: labelOf(option) }));
            item.addEventListener('pointermove', () => {
                if (openDropdown?.node !== node || active === index) return;
                active = index;
                update();
            });
            item.addEventListener('click', () => choose(index));
            return item;
        });
        const update = () => {
            items.forEach((item, index) => item.classList.toggle('is-active', index === active));
            node.setAttribute('aria-activedescendant', items[active].id);
            items[active].scrollIntoView?.({ block: 'nearest' });
        };
        const choose = index => {
            if (openDropdown?.node !== node) return;
            onSelect(options[index].value);
            close(true);
        };
        node.append(...items);
        node.addEventListener('sb-overlay-host-closing', () => close(false));
        node.addEventListener('keydown', event => {
            if (openDropdown?.node !== node) return;
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                close(true);
                return;
            }
            if (event.key === 'Tab') return close(true);
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            if (event.key === 'ArrowDown') active = (active + 1) % items.length;
            if (event.key === 'ArrowUp') active = (active + items.length - 1) % items.length;
            if (event.key === 'Home') active = 0;
            if (event.key === 'End') active = items.length - 1;
            if (event.key === 'Enter' || event.key === ' ') return choose(active);
            update();
        });
        const state = { trigger, node, close };
        state.onPointerdown = event => {
            if (!node.contains(event.target) && !trigger.contains(event.target)) close(false);
        };
        openDropdown = state;
        document.addEventListener('pointerdown', state.onPointerdown, true);
        trigger.setAttribute('aria-expanded', 'true');
        trigger.setAttribute('aria-controls', id);
        hostOverlayLayer(node);
        blockUpstreamDrawerClose(node);
        const rect = trigger.getBoundingClientRect();
        const width = Math.min(Math.max(208, rect.width), innerWidth - 16);
        node.style.width = `${width}px`;
        node.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - width - 8))}px`;
        node.style.top = `${innerHeight - rect.bottom > node.offsetHeight + 14 ? rect.bottom + 6 : Math.max(8, rect.top - node.offsetHeight - 6)}px`;
        update();
        animateIn(node, [{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'none' }], { duration: MOTION_FAST });
        node.focus({ preventScroll: true });
    };
    const onTriggerKeydown = event => {
        if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
        event.preventDefault();
        trigger.click();
    };
    trigger.addEventListener('click', open);
    trigger.addEventListener('keydown', onTriggerKeydown);
    setValue(getValue());
    return {
        setValue,
        close,
        destroy() {
            close(false);
            trigger.removeEventListener('click', open);
            trigger.removeEventListener('keydown', onTriggerKeydown);
        },
    };
}
