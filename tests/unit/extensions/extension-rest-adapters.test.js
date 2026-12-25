/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom DOM assertions. */
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
    translate: text => text,
}));
const openActionMenu = jest.fn();
jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({
    getRevealScrollTop: () => 0,
    positionPopover: () => {},
    openActionMenu,
    openPopover: () => {},
    closeActionMenu: () => {},
    isActionMenuOpen: () => false,
    getActionMenuTrigger: () => null,
}));

// What secrets.js does for a key field it lists in INPUT_MAP: the write clears the field and the placeholder then says a key is stored.
const writeSecret = jest.fn(async secret => {
    for (const input of document.querySelectorAll(`.ds-row-entry--floating:has([data-key="${secret}"]) input`)) {
        input.value = '';
        input.setAttribute('placeholder', '✔️ Key saved (QA)');
    }
    return 'id';
});
jest.unstable_mockModule('../../../public/scripts/secrets.js', () => ({ writeSecret, updateSecretDisplay: jest.fn() }));

const { adoptImageGenerationSettings, adoptQuickReplyRow, adoptQuickReplySetLink, adoptQuickReplySetPicker, adoptSummarizeSettings } = await import('../../../public/scripts/sillybunny-editor/adapters/utility-dialogs.js');
const { createSelectRow } = await import('../../../public/scripts/sillybunny-editor/select-row.js');
const { adaptRegexEditor } = await import('../../../public/scripts/extensions/regex/sillybunny-editor.js');
const { normalizeExtensionSettings } = await import('../../../public/scripts/sillybunny-settings-presentation.js');

const readFile = path => readFileSync(new URL(`../../../public/scripts/${path}`, import.meta.url), 'utf8');

beforeAll(() => {
    // A browser that can mask a text input, where the secret row offers Reveal.
    window.CSS ??= { escape: value => String(value).replace(/([^\w-])/g, '\\$1') };
    window.CSS.supports = () => true;
    new Function(readFileSync(new URL('../../../public/lib/jquery-3.5.1.min.js', import.meta.url), 'utf8')).call(window);
});

afterEach(() => {
    openActionMenu.mockClear();
    writeSecret.mockClear();
    document.body.replaceChildren();
});

describe('a select row', () => {
    beforeEach(() => {
        window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
    });

    test('shows an option written in brackets without them and leaves the option as it is', () => {
        document.body.innerHTML = '<select id="fallback"><option value="99">[ None ]</option><option value="1">Sad</option><option value="2">[Currently selected]</option></select>';
        const select = document.querySelector('#fallback');
        const { row } = createSelectRow({ select, label: 'Fallback', field: 'fallback', searchLabel: 'Search', emptyText: 'No results' });
        expect(row.querySelector('.ds-select-row__value').textContent).toBe('None');
        expect(select.options[0].textContent).toBe('[ None ]');
        select.value = '2';
        select.dispatchEvent(new Event('change'));
        expect(row.querySelector('.ds-select-row__value').textContent).toBe('Currently selected');
    });

    test('keeps brackets that are part of a longer text', () => {
        document.body.innerHTML = '<select id="mode"><option value="a">[Raw] mode</option></select>';
        const { row } = createSelectRow({ select: document.querySelector('#mode'), label: 'Mode', field: 'mode', searchLabel: 'Search', emptyText: 'No results' });
        expect(row.querySelector('.ds-select-row__value').textContent).toBe('[Raw] mode');
    });

    // An extension's action buttons are often `div.menu_button`. A click on one must not reach the row's background
    // handler: the picker would open and take the focus from whatever the action opened (a confirmation dialog).
    test('does not open the picker for a click on an extension action that is not a button element', () => {
        document.body.innerHTML = `
            <label for="speaker">Speaker:</label>
            <div class="flex-container">
                <select id="speaker" class="text_pole flex1"><option value="a">A</option><option value="b">B</option></select>
                <div id="upload" class="menu_button">Upload</div>
                <div id="delete" class="menu_button">Delete</div>
            </div>`;
        const { row, trigger } = createSelectRow({
            select: document.querySelector('#speaker'),
            label: 'Speaker',
            field: 'speaker',
            searchLabel: 'Search',
            emptyText: 'No results',
            suffix: [...document.querySelectorAll('.menu_button')],
        });
        document.body.append(row);
        const clicked = jest.fn();
        row.querySelector('#delete').addEventListener('click', clicked);
        row.querySelector('#delete').click();
        expect(clicked).toHaveBeenCalledTimes(1);
        expect(trigger.getAttribute('aria-expanded')).not.toBe('true');
        expect(document.querySelector('.sb-picker')).toBeNull();

        row.querySelector('.ds-row-text').click();
        expect(trigger.getAttribute('aria-expanded')).toBe('true');
    });

    test('the settings pass keeps a TTS provider action from opening the picker of its select row', () => {
        document.body.innerHTML = `<div id="tts_settings"><div id="tts_provider_settings">
            <label for="speecht5_tts_speaker">Speaker:</label>
            <div class="flex-container">
                <select id="speecht5_tts_speaker" class="text_pole flex1"><option value="a">A</option></select>
                <div id="speecht5_tts_delete_speaker_button" class="menu_button" title="Delete speaker"><i class="fa-solid fa-trash"></i></div>
            </div></div></div>`;
        const scope = document.querySelector('#tts_settings');
        normalizeExtensionSettings(scope);
        const row = scope.querySelector('#speecht5_tts_speaker').closest('.ds-select-row');
        expect(row).not.toBeNull();
        row.querySelector('#speecht5_tts_delete_speaker_button').click();
        expect(row.querySelector('.ds-select-row__trigger')?.getAttribute('aria-expanded')).not.toBe('true');
        expect(document.querySelector('.sb-picker')).toBeNull();
    });
});

describe('the Summarize settings', () => {
    function summarize() {
        document.body.innerHTML = readFile('extensions/memory/settings.html');
        const root = document.querySelector('#memory_settings');
        root.querySelector('input[name="memory_prompt_builder"][value="0"]').checked = true;
        root.querySelector('input[name="memory_position"][value="0"]').checked = true;
        adoptSummarizeSettings(root);
        return root;
    }

    test('the summary box is a text-area field with Restore Previous in its label row, and keeps its id', () => {
        const root = summarize();
        const box = root.querySelector('#memory_contents');
        const field = box.closest('.ds-row-textarea');
        expect(field).not.toBeNull();
        expect(field.querySelector('.ds-row-textarea__label').textContent).toBe('Current summary');
        const labelRow = field.querySelector('.ds-row-textarea__label-row');
        expect(labelRow.contains(root.querySelector('#memory_restore'))).toBe(true);
        expect(labelRow.querySelector('.editor_maximize').dataset.for).toBe('memory_contents');
        expect(root.querySelectorAll('.editor_maximize[data-for="memory_contents"]')).toHaveLength(1);
    });

    test('the prompt builder is a toggle row over the same radios', () => {
        const root = summarize();
        const radios = [...root.querySelectorAll('input[name="memory_prompt_builder"]')];
        expect(radios.map(radio => radio.id)).toEqual(['memory_prompt_builder_raw_blocking', 'memory_prompt_builder_raw_non_blocking', 'memory_prompt_builder_default']);
        const row = radios[0].closest('.ds-toggle-row');
        expect(row).not.toBeNull();
        expect(radios.every(radio => row.contains(radio))).toBe(true);
        expect(row.querySelector('.ds-row-label').textContent.trim()).toBe('Prompt builder');
        expect(row.querySelector('.ds-row-subtitle').textContent).toContain('regular main prompt builder');
        // A change made by the extension shows in the caption.
        radios[1].checked = true;
        window.jQuery(radios[1]).trigger('change');
        expect(row.querySelector('.ds-row-subtitle').textContent).toContain('Does not block the chat');
    });

    test('the injection position keeps the explanation of None as the description of that option', () => {
        const root = summarize();
        const select = root.querySelector('select#memory_position');
        const none = [...select.options].find(option => option.value === '-1');
        expect(none.dataset.sbDescription).toContain('will not be injected into the prompt');
        const inChat = [...select.options].find(option => option.value === '1');
        expect(inChat.dataset.sbDescription).toContain('How many messages before the current end of the chat');
    });

    test('keeps prompt builder descriptions when tooltips move title to data-sttt--title', () => {
        document.body.innerHTML = readFile('extensions/memory/settings.html');
        const root = document.querySelector('#memory_settings');
        for (const node of root.querySelectorAll('[title]')) {
            node.setAttribute('data-sttt--title', node.getAttribute('title'));
            node.removeAttribute('title');
        }
        root.querySelector('input[name="memory_prompt_builder"][value="0"]').checked = true;
        root.querySelector('input[name="memory_position"][value="0"]').checked = true;
        adoptSummarizeSettings(root);
        const row = root.querySelector('input[name="memory_prompt_builder"]').closest('.ds-toggle-row');
        expect(row.querySelector('.ds-row-subtitle').textContent).toContain('regular main prompt builder');
    });
});

describe('a Quick Reply row', () => {
    function quickReplyRow() {
        const button = (classes, title) => `<div class="qr--action menu_button ${classes}" title="${title}"></div>`;
        document.body.innerHTML = `
            <div id="qr--settings"><div id="qr--set-qrList"><div class="qr--set-qrListContents">
                <div class="qr--set-item" data-id="3">
                    <div class="qr--set-itemAdder"><div class="qr--actions">${button('qr--add', 'Add quick reply')}${button('qr--paste', 'Add quick reply from clipboard')}${button('qr--importFile', 'Add quick reply from JSON file')}</div></div>
                    <div class="qr--content">
                        <div class="drag-handle">☰</div>
                        <div class="qr--set-itemLabelContainer"><div class="qr--set-itemIcon menu_button" title="Click to change icon"></div><input class="qr--set-itemLabel text_pole" value="Greeting"></div>
                        <div class="qr--set-optionsContainer">${button('', 'Additional options:\n - large editor')}</div>
                        <textarea id="qr--set--item3" class="qr--set-itemMessage">Hello</textarea>
                        <div class="qr--actions">${button('fa-truck-arrow-right', 'Move quick reply to other set')}${button('fa-copy', 'Copy quick reply to clipboard')}${button('fa-cut', 'Cut quick reply to clipboard')}${button('fa-file-export', 'Export quick reply as file')}${button('fa-trash-can', 'Remove Quick Reply\n---\nShift+Click to skip confirmation')}</div>
                    </div>
                </div>
            </div></div></div>`;
        const item = document.querySelector('.qr--set-item');
        const removed = jest.fn();
        item.querySelector('.fa-trash-can').addEventListener('click', removed);
        adoptQuickReplyRow(item);
        return { item, removed };
    }

    test('is a shared entity row with a grip, the label and message fields, and one menu button', () => {
        const { item } = quickReplyRow();
        expect(item.matches('.ds-entity-row[role="listitem"][data-sb-presentation="manual"]')).toBe(true);
        expect(item.querySelector(':scope > .drag-handle.ds-entity-row__grip')).not.toBeNull();
        expect(item.querySelector(':scope > .ds-entity-row__text > .qr--set-itemLabelContainer > .qr--set-itemLabel').value).toBe('Greeting');
        expect(item.querySelector(':scope > .ds-entity-row__text > #qr--set--item3').value).toBe('Hello');
        expect(item.querySelector(':scope > .ds-entity-row__suffix').children).toHaveLength(1);
        expect(item.querySelector(':scope > .qr--content').hidden).toBe(true);
    });

    test('the menu lists the buttons by their tooltips and runs the extension\'s own button', async () => {
        const { item, removed } = quickReplyRow();
        item.querySelector('.qr--set-itemMenu').click();
        await new Promise(resolve => setTimeout(resolve, 0));
        const { sections } = openActionMenu.mock.calls[0][0];
        expect(sections.map(section => section.items.map(entry => entry.label))).toEqual([
            ['Additional options:', 'Move quick reply to other set', 'Copy quick reply to clipboard', 'Cut quick reply to clipboard', 'Export quick reply as file'],
            ['Add quick reply', 'Add quick reply from clipboard', 'Add quick reply from JSON file'],
            ['Remove Quick Reply'],
        ]);
        expect(sections[2].items[0].danger).toBe(true);
        sections[2].items[0].onSelect();
        expect(removed).toHaveBeenCalledTimes(1);
    });

    test('the menu keeps all actions when tooltips move title to data-sttt--title', async () => {
        const { item } = quickReplyRow();
        for (const node of item.querySelectorAll('[title]')) {
            node.setAttribute('data-sttt--title', node.getAttribute('title'));
            node.removeAttribute('title');
        }
        item.querySelector('.qr--set-itemMenu').click();
        await new Promise(resolve => setTimeout(resolve, 0));
        const { sections } = openActionMenu.mock.calls[0][0];
        expect(sections.map(section => section.items.map(entry => entry.label))).toEqual([
            ['Additional options:', 'Move quick reply to other set', 'Copy quick reply to clipboard', 'Cut quick reply to clipboard', 'Export quick reply as file'],
            ['Add quick reply', 'Add quick reply from clipboard', 'Add quick reply from JSON file'],
            ['Remove Quick Reply'],
        ]);
    });
});

describe('the Quick Reply set controls', () => {
    test('a set link is an entity row with a switch and one menu that runs the hidden pencil and trash can', async () => {
        document.body.innerHTML = '<div class="qr--setList" role="list"><div class="qr--item ds-row ds-row--activatable"><div class="drag-handle">☰</div><select class="qr--set"><option value="A">A</option></select><label class="qr--visible ds-row-suffix" title="Show buttons"><input type="checkbox">Buttons</label><div class="menu_button fa-pencil" title="Edit quick reply set"></div><div class="menu_button qr--del fa-trash-can" title="Remove quick reply set"></div></div></div>';
        const item = document.querySelector('.qr--item');
        const removed = jest.fn();
        item.querySelector('.qr--del').addEventListener('click', removed);
        adoptQuickReplySetLink(item);
        expect(item.matches('.ds-entity-row[role="listitem"]')).toBe(true);
        expect(item.classList.contains('ds-row')).toBe(false);
        expect(item.querySelector('.ds-entity-row__suffix').children).toHaveLength(2);
        expect(item.querySelector('input[type="checkbox"]').getAttribute('role')).toBe('switch');
        item.querySelector('.qr--setlink-menu').click();
        await new Promise(resolve => setTimeout(resolve, 0));
        const { sections } = openActionMenu.mock.calls[0][0];
        expect(sections.map(section => section.items.map(entry => entry.label))).toEqual([['Edit quick reply set'], ['Remove quick reply set']]);
        sections[1].items[0].onSelect();
        expect(removed).toHaveBeenCalledTimes(1);
    });

    test('the set picker is a select row with one menu; the destructive item is last', async () => {
        const button = (id, title) => `<div id="${id}" class="menu_button" title="${title}"></div>`;
        document.body.innerHTML = `<div id="qr--editor"><div class="qr--head"><div class="qr--title">Edit Quick Replies</div><div class="qr--actions"><select id="qr--set"><option>Default</option></select>${button('qr--set-rename', 'Rename quick reply set')}${button('qr--set-new', 'Create new quick reply set')}${button('qr--set-import', 'Import quick reply set')}${button('qr--set-export', 'Export quick reply set')}${button('qr--set-duplicate', 'Duplicate quick reply set')}${button('qr--set-delete', 'Delete quick reply set')}</div></div></div>`;
        adoptQuickReplySetPicker(document.body);
        const row = document.querySelector('#qr--set').closest('.ds-select-row');
        expect(row.querySelector('.ds-row-label').textContent).toBe('Edit Quick Replies');
        expect(row.querySelectorAll('.ds-select-row__menu')).toHaveLength(1);
        expect(document.querySelector('.qr--actions').hidden).toBe(true);
        row.querySelector('.ds-select-row__menu').click();
        await new Promise(resolve => setTimeout(resolve, 0));
        const { sections } = openActionMenu.mock.calls[0][0];
        expect(sections.at(-1).items.map(entry => [entry.label, entry.danger])).toEqual([['Delete quick reply set', true]]);
        expect(sections[0].items).toHaveLength(5);
    });

    test('the set picker ends with Manage Quick Reply Sets', () => {
        window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
        document.body.innerHTML = '<div id="qr--editor"><div class="qr--head"><div class="qr--title">Edit Quick Replies</div><div class="qr--actions"><select id="qr--set"><option>Default</option></select></div></div></div>';
        adoptQuickReplySetPicker(document.body);
        document.querySelector('#qr--set').closest('.ds-select-row').querySelector('.ds-select-row__trigger').click();
        expect([...document.querySelectorAll('.sb-picker__footer-item')].map(item => item.textContent.trim())).toEqual(['Manage Quick Reply Sets']);
    });
});

describe('the Image Generation settings', () => {
    test('the swap button is a button row that keeps its id, and the style picker is titled Preset', () => {
        document.body.innerHTML = '<div id="sd_container"><div id="sd_swap_dimensions" class="right_menu_button" title="Swap width and height" data-i18n="[title]Swap width and height"><i class="fa-solid fa-arrow-right-arrow-left"></i></div><select id="sd_style" class="text_pole"></select></div>';
        const root = document.querySelector('#sd_container');
        const onSwap = jest.fn();
        root.querySelector('#sd_swap_dimensions').addEventListener('click', onSwap);
        adoptImageGenerationSettings(root);
        const swap = root.querySelector('#sd_swap_dimensions');
        expect(swap.matches('.ds-row.ds-button-row')).toBe(true);
        expect(swap.querySelector('.ds-row-label').textContent).toBe('Swap width and height');
        expect(swap.title).toBe('Swap width and height');
        swap.click();
        expect(onSwap).toHaveBeenCalledTimes(1);
        expect(root.querySelector('#sd_style').getAttribute('aria-label')).toBe('Preset');
    });

    /** The extension's own settings template in its container, adopted as the extension does when it starts. */
    function settings() {
        document.body.innerHTML = `<a id="viewSecrets" missing_key_text="❌ Missing key" key_saved_text="✔️ Key saved"></a><div id="sd_container">${readFile('extensions/stable-diffusion/settings.html')}</div>`;
        const root = document.querySelector('#sd_container');
        adoptImageGenerationSettings(root);
        return root;
    }

    test('all setup blocks follow the Source select, including the shared OpenAI model controls', () => {
        const root = settings();
        const wrapper = root.querySelector('#sd_source').parentElement;
        expect(wrapper.matches('.sb-sd-source')).toBe(true);
        expect([...wrapper.querySelectorAll(':scope > [data-sd-source]')].map(node => node.dataset.sdSource)).toEqual(['minimax',
            'auto', 'sdcpp', 'drawthings', 'huggingface', 'chutes', 'electronhub', 'nanogpt', 'vlad', 'horde', 'novel', 'aimlapi', 'zai',
            'openai,aimlapi,zai', 'comfy', 'custom', 'pollinations', 'stability', 'bfl', 'falai', 'workersai', 'google',
            'auto,vlad,extras,horde,drawthings', 'auto,vlad', 'novel', 'novel,togetherai,pollinations,comfy,drawthings,vlad,auto,horde,extras,stability,bfl,sdcpp']);
        expect(wrapper.querySelector('label[for="sd_source"] + small + #sd_source')).not.toBeNull();
    });

    test.each([
        ['auto', '#sd_auto_url', '#sd_auto_validate'], ['sdcpp', '#sd_sdcpp_url', '#sd_sdcpp_validate'],
        ['drawthings', '#sd_drawthings_url', '#sd_drawthings_validate'], ['vlad', '#sd_vlad_url', '#sd_vlad_validate'],
        ['comfy', '#sd_comfy_url', '#sd_comfy_validate'], ['comfy', '#sd_comfy_runpod_url', '#sd_comfy_runpod_validate'],
    ])('%s keeps Connect with %s and its server caption', (source, url, connect) => {
        const root = settings();
        const input = root.querySelector(`.sb-sd-source [data-sd-source="${source}"] ${url}`);
        const row = input.closest('.ds-row-entry--floating');
        expect(row.querySelector(`.ds-row-suffix ${connect}`)).not.toBeNull();
        const caption = row.querySelector('.ds-row-entry__caption');
        expect(caption.textContent).toContain('accessible from the SillyTavern host machine');
        expect(input.getAttribute('aria-describedby')).toContain(caption.id);
    });

    test.each(['huggingface', 'chutes', 'electronhub', 'nanogpt', 'horde', 'novel', 'zai'])('%s shows the API hint as a caption of Source', source => {
        const root = settings();
        normalizeExtensionSettings(root);
        const row = root.querySelector('#sd_source').closest('.ds-select-row');
        const hint = row.querySelector(`.ds-row-subtitle [data-sd-source="${source}"]`);
        expect(hint.textContent).toContain('API');
        expect(row.querySelector('.ds-select-row__trigger').getAttribute('aria-describedby')).toContain(hint.closest('.ds-row-subtitle').id);
    });

    test.each([['google', 'sd_google_api'], ['openai,aimlapi,zai', 'sd_openai_style'], ['electronhub', 'sd_electronhub_quality'], ['comfy', 'sd_comfy_workflow']])('%s keeps the gated %s combo in the Source group', (source, id) => {
        const root = settings();
        normalizeExtensionSettings(root);
        expect(root.querySelector(`.sb-sd-source [data-sd-source="${source}"] .ds-select-row #${id}`)).not.toBeNull();
    });

    test('the Custom source is an entry row with the hint as its caption, an API Key row and the parameters field', () => {
        const root = settings();
        const url = root.querySelector('#sd_custom_url');
        const row = url.closest('.ds-row-entry--floating');
        expect(row.querySelector('.ds-row-entry__title').textContent).toBe('Endpoint Base URL');
        expect(row.querySelector('.ds-row-entry__title').dataset.i18n).toBe('Endpoint Base URL');
        const caption = row.querySelector('.ds-row-entry__caption');
        expect(caption.dataset.i18n).toBe('sd_custom_hint');
        expect(caption.textContent).toMatch(/^Hint: Works with any server/);
        expect(url.getAttribute('aria-describedby')).toContain(caption.id);
        expect(root.querySelector('i[data-i18n="sd_custom_hint"]')).toBeNull();

        const key = root.querySelector('#sd_custom_key');
        expect(key.parentElement.matches('.ds-row-suffix')).toBe(true);
        expect(key.dataset.key).toBe('api_key_custom_openai_sd');
        const title = key.closest('.ds-row').querySelector('.ds-row-label');
        expect([title.textContent, title.dataset.i18n]).toEqual(['API Key', 'API Key']);
        expect(root.querySelector('[data-sd-source="custom"] strong')).toBeNull();
        expect(root.querySelector('[data-sd-source="custom"] #sd_custom_params')).not.toBeNull();
    });

    test('the MiniMax key button is at the end of an API Key row', () => {
        const root = settings();
        const key = root.querySelector('#sd_minimax_key');
        expect(key.parentElement.matches('.ds-row-suffix')).toBe(true);
        expect(key.closest('.ds-row').querySelector('.ds-row-label').textContent).toBe('API Key');
        expect(key.closest('[data-sd-source="minimax"]')).not.toBeNull();
    });

    test.each([
        ['Custom', 'sd_custom_api_key', 'api_key_custom_openai_sd'],
        ['MiniMax', 'sd_minimax_api_key', 'api_key_minimax'],
        ['aimlapi', 'sd_aimlapi_api_key', 'api_key_aimlapi'],
        ['comfy', 'sd_runpod_api_key', 'api_key_comfy_runpod'],
        ['pollinations', 'sd_pollinations_api_key', 'api_key_pollinations'],
        ['stability', 'sd_stability_api_key', 'api_key_stability'],
        ['bfl', 'sd_bfl_api_key', 'api_key_bfl'],
        ['falai', 'sd_falai_api_key', 'api_key_falai'],
        ['workersai', 'sd_cf_workers_api_key', 'api_key_workers_ai'],
    ])('the %s key is a secret entry row: Enter writes it to its secret, empties the field and shows the stored state', async (source, id, secret) => {
        const root = settings();
        const input = root.querySelector(`.sb-sd-source [data-sd-source="${source.toLowerCase()}"] #${id}`);
        expect(input.type).toBe('text');
        expect(input.classList.contains('is-masked')).toBe(true);
        const row = input.closest('.ds-row-entry--floating');
        expect(row.querySelector('.ds-row-suffix > .ds-row-entry__reveal')).not.toBeNull();
        expect(row.querySelector('.ds-row-entry__caps-lock')).not.toBeNull();
        expect(row.querySelector('.ds-row-entry__apply').matches('.menu_button')).toBe(false);
        expect(row.querySelector('.ds-row-suffix > .manage-api-keys').dataset.key).toBe(secret);
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
        await new Promise(resolve => setTimeout(resolve));
        expect(writeSecret).not.toHaveBeenCalled();
        input.value = 'sk-qa';
        const enter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true });
        input.dispatchEvent(enter);
        expect(enter.defaultPrevented).toBe(true);
        await new Promise(resolve => setTimeout(resolve));
        expect(writeSecret).toHaveBeenCalledWith(secret, 'sk-qa');
        expect(input.value).toBe('');
        expect(root.innerHTML).not.toContain('sk-qa');
        const status = row.querySelector('.ds-row-entry__status');
        expect(status.dataset.state).toBe('saved');
        expect(status.hidden).toBe(false);
    });

    test.each([['sd_custom_api_key'], ['sd_minimax_api_key']])('%s: Apply writes the key, and an empty Apply or Enter writes nothing', async id => {
        const root = settings();
        const input = root.querySelector(`#${id}`);
        const apply = input.closest('.ds-row-entry--floating').querySelector('.ds-row-entry__apply');
        apply.click();
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
        await new Promise(resolve => setTimeout(resolve));
        expect(writeSecret).not.toHaveBeenCalled();
        input.value = 'sk-apply';
        input.dispatchEvent(new Event('input'));
        expect(apply.hidden).toBe(false);
        apply.click();
        await new Promise(resolve => setTimeout(resolve));
        expect(writeSecret).toHaveBeenCalledTimes(1);
        expect(writeSecret.mock.calls[0][1]).toBe('sk-apply');
        expect(input.value).toBe('');
    });

    test('a key that the focus leaves keeps its text and Apply, and nothing is written', async () => {
        const root = settings();
        const outside = document.createElement('button');
        document.body.append(outside);
        const input = root.querySelector('#sd_custom_api_key');
        const apply = input.closest('.ds-row-entry--floating').querySelector('.ds-row-entry__apply');
        input.focus();
        input.value = 'sk-typed';
        input.dispatchEvent(new Event('input'));
        outside.focus();
        input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: outside }));
        await new Promise(resolve => setTimeout(resolve));
        expect(input.value).toBe('sk-typed');
        expect(apply.hidden).toBe(false);
        expect(writeSecret).not.toHaveBeenCalled();
    });

    test('a failed write keeps the typed key, says so under the field, and a new edit takes the error away', async () => {
        const root = settings();
        const input = root.querySelector('#sd_custom_api_key');
        const row = input.closest('.ds-row-entry--floating');
        writeSecret.mockImplementationOnce(async () => null);
        input.value = 'sk-refused';
        input.dispatchEvent(new Event('input'));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
        await new Promise(resolve => setTimeout(resolve));
        expect(writeSecret).toHaveBeenCalledWith('api_key_custom_openai_sd', 'sk-refused');
        expect(input.value).toBe('sk-refused');
        expect(row.querySelector('.ds-row-entry__apply').hidden).toBe(false);
        expect(input.getAttribute('aria-invalid')).toBe('true');
        expect(row.textContent).toContain('Could not save the connection key.');
        input.value = 'sk-refused2';
        input.dispatchEvent(new Event('input'));
        expect(input.hasAttribute('aria-invalid')).toBe(false);
        expect(row.textContent).not.toContain('Could not save the connection key.');
    });

    test('another source empties a typed key and its error, as the picker changes the source', async () => {
        const root = settings();
        const input = root.querySelector('#sd_custom_api_key');
        const row = input.closest('.ds-row-entry--floating');
        writeSecret.mockImplementationOnce(async () => null);
        input.value = 'sk-typed';
        input.dispatchEvent(new Event('input'));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
        await new Promise(resolve => setTimeout(resolve));
        expect(input.getAttribute('aria-invalid')).toBe('true');
        const source = root.querySelector('#sd_source');
        source.value = source.options[0].value;
        source.dispatchEvent(new Event('change', { bubbles: true }));
        expect(input.value).toBe('');
        expect(row.querySelector('.ds-row-entry__apply').hidden).toBe(true);
        expect(input.hasAttribute('aria-invalid')).toBe(false);
    });

    test('a field that another write of the same secret empties hides its Apply', () => {
        const root = settings();
        const input = root.querySelector('#sd_minimax_api_key');
        const apply = input.closest('.ds-row-entry--floating').querySelector('.ds-row-entry__apply');
        input.value = 'sk-typed';
        input.dispatchEvent(new Event('input'));
        expect(apply.hidden).toBe(false);
        // What writeSecret() does to every field of the secret after a write from Connections.
        window.jQuery(input).val('').trigger('input');
        expect(apply.hidden).toBe(true);
    });

    test('the optional model is an expander row that keeps the id and the sources of the disclosure', () => {
        const root = settings();
        expect(root.querySelector('details')).toBeNull();
        const expander = root.querySelector('#sd_model_custom_settings');
        expect(expander.matches('.ds-row-expander')).toBe(true);
        expect(expander.getAttribute('data-sd-source').split(',')).toEqual(expect.arrayContaining(['custom', 'minimax', 'novel']));
        const toggle = expander.querySelector('.ds-row-expander__toggle');
        expect(toggle.querySelector('.ds-row-label').dataset.i18n).toBe('Custom model (optional)');
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        const content = expander.querySelector('.ds-row-expander-content');
        expect(content.querySelector('#sd_model_custom')).not.toBeNull();
        expect(content.hidden).toBe(true);
        toggle.click();
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        // The extension's source switch shows and hides it by its `data-sd-source`.
        $(expander).toggle(false);
        expect(expander.style.display).toBe('none');
    });

    /** The group that holds `#id`: its section, its heading and description, and its boxed list. */
    function groupOf(root, id) {
        const section = root.querySelector(`#${id}`).closest('.sb-editor-section');
        const list = section.querySelector(':scope > .ds-pref-group');
        const heading = section.querySelector(':scope > .ds-pref-group-header > .ds-pref-group-heading');
        const description = section.querySelector(':scope > .ds-pref-group-header > .ds-pref-group-subtitle');
        return { section, list, heading, description };
    }

    test('Chat Message Visibility is a group whose heading and description sit above its list of four switches', () => {
        const root = settings();
        normalizeExtensionSettings(root);
        const { list, heading, description } = groupOf(root, 'sd_wand_visible');
        expect([heading.localName, heading.textContent.trim(), heading.dataset.i18n]).toEqual(['h4', 'Chat Message Visibility (by source)', 'Chat Message Visibility (by source)']);
        expect([description.textContent.trim(), description.dataset.i18n]).toEqual(['Uncheck to hide the extension\'s messages in chat prompts.', 'Uncheck to hide the extension\'s messages in chat prompts.']);
        expect(list.contains(heading) || list.contains(description)).toBe(false);
        expect(list.getAttribute('aria-labelledby')).toBe(heading.id);
        expect(list.getAttribute('aria-describedby')).toContain(description.id);
        const switches = [...list.querySelectorAll('.ds-row-switch input[type="checkbox"]')].map(input => input.id);
        expect(switches).toEqual(['sd_wand_visible', 'sd_command_visible', 'sd_interactive_visible', 'sd_tool_visible']);
        expect([...list.querySelectorAll('.ds-row-label')].map(label => label.textContent.trim())).toEqual(['Extensions Menu', 'Slash Command', 'Interactive Mode', 'Function Tool']);
    });

    test('the Style heading and description sit above the list of the preset, the prompt prefixes and Shareable', () => {
        const root = settings();
        normalizeExtensionSettings(root);
        const { list, heading, description } = groupOf(root, 'sd_style');
        expect(heading.textContent.trim()).toBe('Style');
        expect(heading.querySelector('[data-i18n="Style"]')).not.toBeNull();
        expect(description.dataset.i18n).toBe('Choose or save prompt prefixes and negative prompts for image generation.');
        expect(list.contains(heading) || list.contains(description)).toBe(false);
        for (const id of ['sd_style', 'sd_prompt_prefix', 'sd_negative_prompt', 'sd_character_prompt_share']) expect(list.contains(root.querySelector(`#${id}`))).toBe(true);
        expect(list.contains(root.querySelector('#sd_wand_visible'))).toBe(false);
        expect(root.querySelector('.sb-settings-flat-header')).toBeNull();
    });

    test('Shareable is a switch row titled Shareable with the explanation as its subtitle', () => {
        const root = settings();
        normalizeExtensionSettings(root);
        const row = root.querySelector('#sd_character_prompt_share').closest('.ds-row');
        expect(row.matches('label.ds-row-switch')).toBe(true);
        const title = row.querySelector('.ds-row-text > .ds-row-label');
        const subtitle = row.querySelector('.ds-row-text > .ds-row-subtitle');
        expect(title.textContent.trim()).toBe('Shareable');
        expect([subtitle.textContent.trim(), subtitle.dataset.i18n]).toEqual(['When checked, character-specific prompts will be saved with the character card data.', 'When checked, character-specific prompts will be saved with the character card data.']);
        expect(title.contains(subtitle)).toBe(false);
        // A bracketed note qualifies its title and stays in it; the tooltip remains that row's subtitle.
        const extend = root.querySelector('#sd_free_extend').closest('.ds-row');
        expect(extend.querySelector('.ds-row-label').textContent.replace(/\s+/g, ' ').trim()).toBe('Extend free mode prompts (interactive/commands)');
    });

    test('adopting the settings twice leaves them as they are', () => {
        const root = settings();
        const html = root.innerHTML;
        adoptImageGenerationSettings(root);
        expect(root.innerHTML).toBe(html);
    });

    test('adopts the swap button when tooltips move title to data-sttt--title', () => {
        document.body.innerHTML = '<div id="sd_container"><div id="sd_swap_dimensions" class="right_menu_button" data-sttt--title="Swap width and height" data-i18n="[title]Swap width and height"><i class="fa-solid fa-arrow-right-arrow-left"></i></div><select id="sd_style" class="text_pole"></select></div>';
        const root = document.querySelector('#sd_container');
        adoptImageGenerationSettings(root);
        const swap = root.querySelector('#sd_swap_dimensions');
        expect(swap.matches('.ds-row.ds-button-row')).toBe(true);
        expect(swap.querySelector('.ds-row-label').textContent).toBe('Swap width and height');
    });
});

describe('the regex editor', () => {
    function editor() {
        document.body.innerHTML = readFile('extensions/regex/editor.html');
        const root = document.querySelector('#regex_editor_template');
        root.querySelector('.regex_script_name').value = 'Trim quotes';
        root.querySelector('.find_regex').value = '/"/g';
        root.querySelector('input[name="replace_position"][value="2"]').checked = true;
        const result = adaptRegexEditor(root);
        return { root, result };
    }

    test('the Test Mode button is a label-only toggle whose pressed state follows the test fields', async () => {
        const { root } = editor();
        const toggle = root.querySelector('#regex_test_mode_toggle');
        const fields = root.querySelector('#regex_test_mode');

        expect(toggle.querySelector('i')).toBeNull();
        expect(toggle.textContent.trim()).toBe('Test Mode');
        expect(fields.classList.contains('displayNone')).toBe(true);
        expect(toggle.getAttribute('aria-pressed')).toBe('false');
        fields.classList.toggle('displayNone');
        await Promise.resolve();
        expect(toggle.getAttribute('aria-pressed')).toBe('true');
        fields.classList.toggle('displayNone');
        await Promise.resolve();
        expect(toggle.getAttribute('aria-pressed')).toBe('false');
    });

    test('an invalid Find Regex is named under its field, not in the banner, and a valid one clears it', async () => {
        const { root } = editor();
        const banner = root.querySelector('#regex_info_block');
        const find = root.querySelector('.find_regex');
        const show = (type, text) => {
            banner.className = `info-block ${type}`;
            banner.textContent = text;
        };

        show('error', 'Invalid Find Regex');
        await Promise.resolve();
        const error = find.closest('.ds-row').querySelector('.ds-row-entry__error');
        expect(error.textContent).toBe('Invalid find regex');
        expect(find.getAttribute('aria-invalid')).toBe('true');
        expect(find.getAttribute('aria-describedby')).toContain(error.id);
        expect(banner.textContent).toBe('');
        expect(banner.classList.contains('info-block')).toBe(false);

        show('error', 'Invalid regular expression: /(/: Unterminated group');
        await Promise.resolve();
        expect(find.closest('.ds-row').querySelector('.ds-row-entry__error').textContent).toBe('Invalid regular expression: /(/: Unterminated group');

        show('hint', 'Applies to all matches');
        await Promise.resolve();
        expect(find.hasAttribute('aria-invalid')).toBe(false);
        expect(find.closest('.ds-row').querySelector('.ds-row-entry__error')).toBeNull();
        expect(banner.textContent).toBe('Applies to all matches');
    });

    test('keeps every control the extension reads by its own selector', () => {
        const { root } = editor();
        for (const selector of ['.regex_script_name', '.find_regex', '.regex_replace_string', '.regex_trim_strings', 'input[name="disabled"]', 'input[name="run_on_edit"]', 'input[name="only_format_display"]', 'input[name="only_format_prompt"]', 'select[name="substitute_regex"]', 'input[name="min_depth"]', 'input[name="max_depth"]', '#regex_test_input', '#regex_test_output', '#regex_test_mode_toggle']) {
            expect(root.querySelectorAll(selector)).toHaveLength(selector.startsWith('input[name="replace_position"') ? 5 : 1);
        }
        expect(root.querySelectorAll('input[name="replace_position"]')).toHaveLength(5);
        expect(root.querySelector('.regex_script_name').value).toBe('Trim quotes');
        expect(root.querySelector('input[name="replace_position"][value="2"]').checked).toBe(true);
    });

    test('puts the body in boxed groups with headings', () => {
        const { root } = editor();
        const groups = [...root.querySelectorAll('.sb-editor-section')];
        expect(groups.map(group => group.querySelector('.ds-pref-group-heading')?.textContent ?? null)).toEqual([null, 'Affects', 'Other Options', 'Ephemerality']);
        expect(groups[0].querySelectorAll('.ds-row-entry--floating')).toHaveLength(2);
        expect(groups[0].querySelectorAll('.ds-row-textarea')).toHaveLength(2);
        expect(groups[1].querySelectorAll('.ds-row-check')).toHaveLength(5);
        expect(groups[1].querySelectorAll('.ds-row--spin')).toHaveLength(2);
        expect(groups[2].querySelectorAll('.ds-row-switch')).toHaveLength(2);
        expect(groups[2].querySelectorAll('.ds-select-row')).toHaveLength(1);
        expect(groups[3].querySelectorAll('.ds-row-switch')).toHaveLength(2);
        expect(root.querySelector('#regex_test_mode').matches('.ds-pref-group.displayNone')).toBe(true);
    });
});

describe('the extension settings pass', () => {
    function page(html) {
        document.body.innerHTML = `<div id="demo_container">${html}</div>`;
        const scope = document.querySelector('#demo_container');
        const report = normalizeExtensionSettings(scope);
        return { scope, report };
    }

    test('a labelled text area becomes a text-area field with its hint as the caption', () => {
        const { scope, report } = page('<div><label for="prefix">Common prefix</label><small>Won\'t be used in groups.</small><textarea id="prefix" class="text_pole"></textarea></div>');
        expect(report.textareas).toBe(1);
        const field = scope.querySelector('#prefix').closest('.ds-row-textarea');
        expect(field.querySelector('.ds-row-textarea__label').textContent).toBe('Common prefix');
        expect(field.querySelector('.ds-row-textarea__caption').textContent).toBe('Won\'t be used in groups.');
    });

    test('sliders listed one after another each get a row, even when a label was left behind', () => {
        const { scope, report } = page(`<div>
            <label for="a_slider"><span>Length (</span><span id="a_value">5</span><span>)</span><small>0 = default</small></label>
            <input id="a_slider" type="range" min="0" max="9" value="5">
            <label for="b_slider" class="title_restorable"><span>Interval</span><div id="b_auto" class="right_menu_button" title="Auto"></div></label>
            <input id="b_slider" type="range" min="0" max="9" value="1">
        </div>`);
        expect(report.sliders).toBe(2);
        const first = scope.querySelector('#a_slider').closest('.ds-row-slider');
        expect(first.querySelector('.ds-row-label').textContent).toContain('Length');
        expect(first.querySelector('.ds-row-subtitle').textContent).toBe('0 = default');
        const second = scope.querySelector('#b_slider').closest('.ds-row-slider');
        expect(second.querySelector('.ds-row-label').classList.contains('title_restorable')).toBe(false);
        expect(second.querySelector('.ds-row-suffix').contains(scope.querySelector('#b_auto'))).toBe(true);
    });

    test('a select with the description above its wrapper takes it as the row caption', () => {
        const { scope } = page('<div><small>Save and switch between groups.</small><div class="flex-container"><select id="presets" aria-label="Preset"><option value="">[No presets saved]</option></select><div id="make" class="menu_button" title="Create"></div></div></div>');
        const row = scope.querySelector('#presets').closest('.ds-select-row');
        expect(row.querySelector('.ds-row-label').textContent).toBe('Preset');
        expect(row.querySelector('.ds-row-subtitle').textContent).toBe('Save and switch between groups.');
        expect(row.querySelector('.ds-select-row__value').textContent).toBe('No presets saved');
    });

    test('keeps loose button subtitles and tooltip-titled field names when tooltips move title to data-sttt--title', () => {
        const { scope } = page(`
            <div>
                <select id="deepl_api_endpoint" class="text_pole" data-sttt--title="DeepL API Endpoint"><option value="free">Free</option></select>
            </div>
            <div class="ds-pref-group">
                <div class="ds-row"><span class="ds-row-label">Existing</span></div>
                <div id="demo_action" class="menu_button" data-sttt--title="Run the demo action" data-i18n="[title]Run the demo action"><span>Run Demo</span></div>
            </div>
        `);
        const selectRow = scope.querySelector('#deepl_api_endpoint').closest('.ds-select-row');
        expect(selectRow).not.toBeNull();
        expect(selectRow.querySelector('.ds-row-label').textContent).toBe('DeepL API Endpoint');

        const buttonRow = scope.querySelector('#demo_action').closest('.ds-row-actions');
        expect(buttonRow).not.toBeNull();
        expect(buttonRow.querySelector('.ds-row-subtitle').textContent).toBe('Run the demo action');
    });
});
