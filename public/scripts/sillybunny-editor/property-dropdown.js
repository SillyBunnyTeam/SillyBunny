import { animateIn, MOTION_FAST } from '../sillybunny-motion.js';
import { blockUpstreamDrawerClose } from '../sillybunny-sheet.js';
import { hostOverlayLayer } from './overlay-host.js';

let openDropdown = null;

/**
 * Opens a compact listbox for an editor property. Use `openPicker` for searchable choices or a mobile sheet.
 * @param {{ trigger: HTMLButtonElement, id: string, label: string, surfaceClass: string, optionClass: string, options: Array<{ value: *, label: string }>, getValue: () => *, matches: (optionValue: *, value: *) => boolean, onSelect: (value: *) => void, renderValue: (value: *, option: ({ value: *, label: string }|undefined)) => void }} config
 * @returns {{ setValue: (value: *) => void, close: (restoreFocus?: boolean) => void, destroy: () => void }}
 */
export function openPropertyDropdown({ trigger, id, label, surfaceClass, optionClass, options, getValue, matches, onSelect, renderValue }) {
    const close = (restoreFocus = false) => {
        const state = openDropdown;
        if (!state || state.trigger !== trigger) return;
        openDropdown = null;
        document.removeEventListener('pointerdown', state.onPointerdown);
        trigger.setAttribute('aria-expanded', 'false');
        trigger.removeAttribute('aria-controls');
        state.node.remove();
        if (restoreFocus && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
    const setValue = value => renderValue(value, options.find(option => matches(option.value, value)));
    const open = () => {
        if (openDropdown?.trigger === trigger) return close(true);
        openDropdown?.close();
        const node = document.createElement('div');
        node.className = surfaceClass;
        node.id = id;
        node.setAttribute('role', 'listbox');
        node.setAttribute('aria-label', label);
        node.tabIndex = 0;
        let active = Math.max(0, options.findIndex(option => matches(option.value, getValue())));
        const items = options.map((option, index) => {
            const item = document.createElement('div');
            item.className = optionClass;
            item.id = `${id}-${index}`;
            item.setAttribute('role', 'option');
            item.setAttribute('aria-selected', String(index === active));
            const check = document.createElement('i');
            check.className = 'fa-solid fa-check';
            check.setAttribute('aria-hidden', 'true');
            item.append(check, Object.assign(document.createElement('span'), { textContent: option.label }));
            item.addEventListener('pointermove', () => { active = index; update(); });
            item.addEventListener('click', () => choose(index));
            return item;
        });
        const update = () => {
            items.forEach((item, index) => item.classList.toggle('is-active', index === active));
            node.setAttribute('aria-activedescendant', items[active].id);
            items[active].scrollIntoView?.({ block: 'nearest' });
        };
        const choose = index => {
            onSelect(options[index].value);
            close(true);
        };
        node.append(...items);
        node.addEventListener('keydown', event => {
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
        document.addEventListener('pointerdown', state.onPointerdown);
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
