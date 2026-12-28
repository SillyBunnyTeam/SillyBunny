import { t } from './i18n.js';
import { closePicker, isPickerOpen, openPicker } from './sillybunny-editor/picker.js';
import { getPersonaTags, isPersonaFavorite, tagPickerItems } from './sillybunny-persona-labels.js';

/** What a press makes of a filter, as in the list of characters: show only these, leave these out, off. */
const NEXT_STATE = { selected: 'excluded', excluded: undefined };
const nextState = state => (state in NEXT_STATE ? NEXT_STATE[state] : 'selected');

function filterButton(label, glyph, className = '') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `sb-tag-filter-menu-button ${className}`.trim();
    button.title = label;
    button.setAttribute('aria-label', label);
    const icon = document.createElement('i');
    icon.className = `fa-solid fa-${glyph}`;
    icon.setAttribute('aria-hidden', 'true');
    button.append(icon);
    return button;
}

/**
 * The filter row of the persona list: the favorites button and the tag menu of the list of characters. The tag menu offers the
 * tags that a persona has.
 * @param {object} options
 * @param {() => void} options.onChange
 * @param {() => void} options.onManageTags
 */
export function createPersonaFilters({ onChange, onManageTags }) {
    let favorites;
    /** @type {Map<string, 'selected'|'excluded'>} */
    const tagStates = new Map();
    /** @type {import('./tags.js').Tag[]} */
    let offered = [];
    /** @type {ReturnType<typeof openPicker>|null} */
    let picker = null;

    const element = document.createElement('div');
    element.className = 'sb-character-list__filters ds-tag-filter';
    const star = filterButton(t`Show Only Favorites`, 'star', 'is-favorites');
    const tagButton = filterButton(t`Show Tag List`, 'tags');
    const count = document.createElement('span');
    count.className = 'sb-tag-filter-menu-count';
    count.setAttribute('aria-hidden', 'true');
    tagButton.append(count);
    element.append(star, tagButton);

    function sync() {
        star.classList.toggle('is-active', favorites === 'selected');
        star.classList.toggle('is-excluded', favorites === 'excluded');
        star.setAttribute('aria-pressed', String(Boolean(favorites)));
        count.textContent = String(tagStates.size);
        count.hidden = !tagStates.size;
        tagButton.classList.toggle('is-active', tagStates.size > 0);
        tagButton.hidden = !offered.length;
        if (tagButton.hidden) picker?.close();
    }

    function change(update) {
        update();
        sync();
        onChange();
    }

    const clear = () => change(() => {
        favorites = undefined;
        tagStates.clear();
    });

    const closeTagPicker = () => {
        if (isPickerOpen(tagButton)) closePicker({ animate: false, restoreFocus: false });
    };

    star.addEventListener('click', () => change(() => { favorites = nextState(favorites); }));
    tagButton.addEventListener('click', () => {
        picker = openPicker({
            trigger: tagButton, title: t`Show Tag List`, multiple: true, items: tagPickerItems(offered), bounds: element.closest('.sb-character-list'),
            getItemState: id => tagStates.get(id) ?? null,
            onSelect: id => change(() => {
                const state = nextState(tagStates.get(id));
                if (state) tagStates.set(id, state);
                else tagStates.delete(id);
            }),
            footer: [
                { label: t`Clear All Filters`, icon: 'fa-solid fa-filter-circle-xmark', onSelect: clear },
                { label: t`Manage Tags`, icon: 'fa-solid fa-tags', onSelect: onManageTags },
            ],
        });
    });
    sync();

    return {
        element,
        clear,
        closePicker: closeTagPicker,
        get isActive() { return Boolean(favorites) || tagStates.size > 0; },
        setPersonas(avatarIds) {
            offered = [...new Set(avatarIds.flatMap(getPersonaTags))];
            for (const id of tagStates.keys()) {
                if (!offered.some(tag => tag.id === id)) tagStates.delete(id);
            }
            sync();
            if (picker && isPickerOpen(tagButton)) picker.refresh(tagPickerItems(offered));
        },
        matches(avatarId) {
            if (favorites && isPersonaFavorite(avatarId) !== (favorites === 'selected')) return false;
            if (!tagStates.size) return true;
            const own = new Set(getPersonaTags(avatarId).map(tag => tag.id));
            return [...tagStates].every(([id, state]) => own.has(id) === (state === 'selected'));
        },
        destroy() {
            if (isPickerOpen(tagButton)) closePicker({ animate: false });
        },
    };
}
