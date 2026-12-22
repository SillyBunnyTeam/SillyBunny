import { t } from '../../i18n.js';
import { openDialog } from '../dialog.js';
import { bindListFocus } from '../list-focus.js';
import { createListShowMore } from '../list-show-more.js';
import { createButtonRow, createPrefGroup, releaseRowIds } from '../rows.js';
import { createStatusPage } from '../status-page.js';

/*
 * The Available Voices window of the TTS extension. A provider can list thousands of voices, so the rows are built only as
 * they are shown: the first fifty, and fifty more for each Show More, as the shell's other long lists do. The header search
 * filters every voice, not only the rows that are built.
 */

const BATCH_SIZE = 50;
const ROW_SELECTOR = '.voice_preview';

/**
 * Whether a voice answers to every word of the query, in its name, its ID or its language, in any case.
 * @param {{ name?: string, voice_id?: string, lang?: string }} voice
 * @param {string[]} words Lower-case words of the query.
 */
function voiceMatches(voice, words) {
    const text = [voice.name, voice.voice_id, voice.lang].filter(Boolean).join(' ').toLowerCase();
    return words.every(word => text.includes(word));
}

/** The row of one voice, with the upstream classes that the extension's stylesheet and its preview audio use. */
function createVoiceRow(voice, index, onPreview) {
    const title = String(voice.name || voice.voice_id || index + 1);
    const row = createButtonRow({
        label: title,
        icon: 'play',
        start: true, // A voice is one choice of the list, so its name starts the row.
        field: `tts-voice-${index}`,
        onActivate: () => onPreview(voice.voice_id),
    });
    row.row.classList.add('voice_preview');
    // The list's focus keeper moves the one Tab stop between rows that carry the attribute.
    row.row.setAttribute('tabindex', '0');
    const label = row.row.querySelector('.ds-row-label');
    const language = document.createElement('span');
    language.className = 'voice_lang';
    language.textContent = voice.lang || '';
    const name = document.createElement('b');
    name.className = 'voice_name';
    name.textContent = title;
    // The space keeps the language and the name apart in the row's accessible name, as in upstream's markup.
    label.replaceChildren(language, ...(voice.lang ? [' '] : []), name);
    if (voice.preview_url) {
        // `tts_preview()` finds a voice's sample by the voice's ID.
        const audio = document.createElement('audio');
        audio.id = voice.voice_id;
        audio.src = voice.preview_url;
        audio.dataset.disabled = String(voice.preview_url == false);
        audio.hidden = true;
        row.row.append(audio);
    }
    return row.row;
}

/** Stops a sample that still plays and lets the row's ids go. */
function releaseRow(row) {
    for (const audio of row.querySelectorAll('audio')) {
        audio.pause();
        audio.currentTime = 0;
        audio.removeAttribute('src');
        audio.load?.();
    }
    releaseRowIds(row);
}

/**
 * Opens the window.
 * @param {object} options
 * @param {{ name?: string, voice_id: string, lang?: string, preview_url?: string|false }[]} options.voices
 * @param {string|null} [options.error] Shown in place of the list when the provider could not list its voices.
 * @param {(voiceId: string) => void} options.onPreview Plays a voice's sample.
 * @returns {ReturnType<typeof openDialog>}
 */
export function openTtsVoicesDialog({ voices, error = null, onPreview }) {
    const title = t`Available Voices`;
    const content = document.createElement('div');
    content.className = 'sb-dialog-rows sb-tts-voices';
    if (error || !voices.length) {
        if (error) content.append(createStatusPage({ state: 'error', title: t`Error`, description: error, compact: true }).element);
        return openDialog({ tier: 'window', size: 'content', title, content });
    }

    /** @type {Map<number, HTMLElement>} Rows that were built, by voice index; kept while the window is open. */
    const built = new Map();
    let batches = 1;
    let lastQuery = '';
    let dialog = null;

    const group = createPrefGroup({ field: 'tts-voices' });
    group.group.setAttribute('aria-label', title);
    let fromKeyboard = false;
    const showMore = createListShowMore({ onShowMore: () => {
        const before = group.group.querySelectorAll(ROW_SELECTOR).length;
        batches += 1;
        render();
        const firstAdded = group.group.querySelectorAll(ROW_SELECTOR)[before];
        if (fromKeyboard && firstAdded instanceof HTMLElement) listFocus.focusRow(firstAdded);
    } });
    // A press from the keyboard has no pointer: its click has a detail of zero. The capture runs before the button's own handler.
    showMore.element.addEventListener('click', event => {
        fromKeyboard = event.detail === 0;
    }, true);
    // In a boxed list, Show More is the button row after the last voice.
    showMore.button.classList.add('ds-row', 'ds-button-row');
    const showMoreLabel = document.createElement('span');
    showMoreLabel.className = 'ds-row-label';
    showMoreLabel.textContent = showMore.button.textContent;
    showMore.button.replaceChildren(showMoreLabel);
    const empty = createStatusPage({
        state: 'no-results', title: t`No Results Found`, description: t`Try a different search`, compact: true,
    });
    empty.element.hidden = true;
    content.append(group.section, empty.element);
    // A list that fits one batch keeps every voice in the Tab order, as a short boxed list does.
    const listFocus = bindListFocus(group.group, {
        rowSelector: ROW_SELECTOR,
        singleTabStop: voices.length > BATCH_SIZE,
        trailingStops: () => (showMore.isComplete ? [] : [showMore.button]),
    });

    function render() {
        const query = dialog?.search?.query.trim().toLowerCase() ?? '';
        if (query !== lastQuery) {
            lastQuery = query;
            batches = 1;
        }
        const words = query.split(/\s+/).filter(Boolean);
        const limit = batches * BATCH_SIZE;
        const shown = [];
        let matches = 0;
        voices.forEach((voice, index) => {
            if (words.length && !voiceMatches(voice, words)) return;
            matches += 1;
            if (shown.length < limit) shown.push(index);
        });
        const rows = shown.map(index => {
            let row = built.get(index);
            if (!row) built.set(index, row = createVoiceRow(voices[index], index, onPreview));
            return row;
        });
        // Rows move in place: rebuilding the children would detach a focused row or Show More and drop the focus to the page.
        let cursor = group.group.firstElementChild;
        for (const row of rows) {
            if (row === cursor) cursor = cursor.nextElementSibling;
            else group.group.insertBefore(row, cursor);
        }
        while (cursor && cursor !== showMore.element) {
            const next = cursor.nextElementSibling;
            cursor.remove();
            cursor = next;
        }
        if (!cursor) group.group.append(showMore.element);
        showMore.update({ shown: shown.length, total: matches });
        group.section.hidden = !shown.length;
        empty.element.hidden = Boolean(shown.length);
        dialog?.search?.report(matches, voices.length);
    }

    render();
    dialog = openDialog({
        tier: 'window',
        size: 'content',
        title,
        content,
        search: {
            placeholder: t`Search…`,
            label: t`Search Voices`,
            toggleLabel: t`Search`,
            collapsed: true,
            escapeClearsFirst: true,
            closeEmptyOnBlur: true,
            typeToSearchSelector: ROW_SELECTOR,
            onChange: () => render(),
        },
    });
    void dialog.closed.then(() => {
        listFocus.destroy();
        showMore.destroy();
        for (const row of built.values()) releaseRow(row);
        built.clear();
    });
    return dialog;
}
