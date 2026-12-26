/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom DOM assertions. */
import { afterEach, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { readFileSync } from 'node:fs';

jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
const openPicker = jest.fn();
jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/picker.js', () => ({ closePicker: jest.fn(), isPickerOpen: () => false, openPicker }));
const adapters = await import('../../../public/scripts/sillybunny-editor/adapters/utility-dialogs.js');
const { releaseRowIds } = await import('../../../public/scripts/sillybunny-editor/rows.js');

function root(html) {
    const node = document.createElement('div');
    node.innerHTML = html;
    document.body.append(node);
    return node;
}
function template(path) {
    return root(readFileSync(new URL(`../../../public/scripts/extensions/${path}.html`, import.meta.url), 'utf8')).firstElementChild;
}

afterEach(() => {
    openPicker.mockClear();
    releaseRowIds(document.body);
    document.body.replaceChildren();
});

test.each(['', '0', '-2', '1001', '1.8'])('spin rows preserve Popup numeric input %j without adding normalization', value => {
    const dlg = root('<div class="popup-content">Recent Chats Settings</div><div class="popup-inputs"><label class="text_label"><span data-i18n="Max recent chats">Max recent chats</span><input id="maxRecentChats" type="number" min="1" max="1000" step="1"></label></div>');
    const input = dlg.querySelector('input');
    const changed = jest.fn();
    input.addEventListener('change', changed);
    const popup = { content: dlg.querySelector('.popup-content'), inputControls: dlg.querySelector('.popup-inputs') };
    const options = adapters.utilityFormOptions({ title: 'Recent Chats Settings', clearContent: true });
    options.onOpening(popup);
    input.value = value;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    expect(input.value).toBe(value);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(input.closest('.ds-row-suffix')).not.toBeNull();
    expect([input.min, input.max, input.step]).toEqual(['1', '1000', '1']);
    expect(popup.content.querySelector('[data-i18n]').textContent).toBe('Max recent chats');
    options.onClose(popup);
});

test.each(['text', 'password'])('entry rows keep adopted %s input, autocomplete, IDs, values and events', type => {
    const dlg = root(`<div class="popup-content">Title</div><textarea class="popup-input" rows="1">main value</textarea><div class="popup-inputs"><label class="text_label"><span>Optional label</span><input id="extra" type="${type}" autocomplete="off" value="optional"></label></div>`);
    const mainInput = dlg.querySelector('textarea');
    const input = dlg.querySelector('input');
    const popup = { mainInput, content: dlg.querySelector('.popup-content'), inputControls: dlg.querySelector('.popup-inputs') };
    const options = adapters.utilityFormOptions({ mainLabel: 'Name', clearContent: true });
    options.onOpening(popup);
    expect(popup.content.querySelector('textarea')).toBe(mainInput);
    expect(popup.content.querySelector('input')).toBe(input);
    expect([input.type, input.autocomplete, input.value, input.id]).toEqual([type, 'off', 'optional', 'extra']);
    options.onClose(popup);
    expect(mainInput.value).toBe('main value');
});

test('clearContent keeps the Alert heading that aria-labelledby points at', () => {
    const dlg = root('<div class="popup-content"><h3 class="sb-dialog__heading">Add Secret</h3><p>Body text</p></div><textarea class="popup-input" rows="1"></textarea><div class="popup-inputs"></div>');
    const popup = { mainInput: dlg.querySelector('textarea'), content: dlg.querySelector('.popup-content'), inputControls: dlg.querySelector('.popup-inputs') };
    const heading = popup.content.querySelector('h3');
    const options = adapters.utilityFormOptions({ mainLabel: 'Value', clearContent: true });
    options.onOpening(popup);
    expect(popup.content.firstElementChild).toBe(heading);
    expect(popup.content.textContent).not.toContain('Body text');
    expect(popup.content.querySelector('textarea')).toBe(popup.mainInput);
    options.onClose(popup);
});

test('image review adopts both textareas and the frame-created switch row', () => {
    const dlg = root('<div class="popup-content">Cancel to abort</div><textarea class="popup-input" rows="8">positive</textarea><div class="popup-inputs"><label class="text_label"><span>Negative prompt</span><textarea id="sd_refine_negative" rows="4">negative</textarea></label><label class="ds-row-switch"><span>Resolution</span><input id="sd_use_saved_resolution" type="checkbox" checked></label></div>');
    const popup = { mainInput: dlg.querySelector('textarea'), content: dlg.querySelector('.popup-content'), inputControls: dlg.querySelector('.popup-inputs') };
    const switchRow = dlg.querySelector('.ds-row-switch');
    const options = adapters.utilityFormOptions({ mainLabel: 'Prompt' });
    options.onOpening(popup);
    expect(popup.content.querySelectorAll('.ds-row--stacked')).toHaveLength(2);
    expect(popup.content.querySelector('.ds-row-switch')).toBe(switchRow);
    expect(dlg.querySelector('#sd_refine_negative').value).toBe('negative');
    options.onClose(popup);
});

test('regex import adopts all three radios and retains native input handlers and i18n captions', () => {
    const node = template('regex/importTarget');
    const inputs = [...node.querySelectorAll('input')];
    const attributes = inputs.map(input => [input.id, input.name, input.value]);
    const changed = jest.fn();
    inputs[1].addEventListener('input', changed);
    const options = adapters.regexImportOptions(node);
    expect(options.tier).toBe('dialog');
    expect([...node.querySelectorAll('input')]).toEqual(inputs);
    expect(inputs.map(input => [input.id, input.name, input.value])).toEqual(attributes);
    inputs[1].click();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(node.querySelectorAll('.sb-boolean-radio-option [data-i18n]')).toHaveLength(3);
    options.onClose();
});

test.each(['mediawiki', 'fandom'])('%s preserves URL/filter inputs and both output radio events', kind => {
    const node = template(`attachments/${kind}-scrape`);
    const inputs = [...node.querySelectorAll('input')];
    const attributes = inputs.map(input => [input.id, input.name, input.type, input.value]);
    const changed = jest.fn();
    inputs.at(-1).addEventListener('input', changed);
    const options = adapters.scraperDialogOptions(node, kind);
    expect(inputs.every(input => node.contains(input))).toBe(true);
    expect(inputs.map(input => [input.id, input.name, input.type, input.value])).toEqual(attributes);
    expect(node.querySelectorAll('.ds-row-entry')).toHaveLength(2);
    expect(node.querySelectorAll('.ds-toggle-row__group input')).toHaveLength(2);
    expect(node.textContent).toContain('Not recommended.');
    inputs.at(-1).click();
    expect(changed).toHaveBeenCalledTimes(1);
    options.onClose({ content: node });
});

test('Quick Reply select retains its value after cleanup and forwards transfer shortcuts once', () => {
    const node = root('<h3>Transfer Quick Reply</h3><h4>Source: Reply</h4><select autofocus><option value="">-- Select QR Set --</option><option value="target">Target</option></select><p><small>Transfer hint</small></p>');
    const select = node.querySelector('select');
    const keyboard = jest.fn();
    select.addEventListener('keydown', keyboard);
    const options = adapters.quickReplyTransferOptions(node);
    node.querySelector('button').click();
    openPicker.mock.calls[0][0].onSelect('target');
    node.querySelector('button').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true }));
    expect(keyboard).toHaveBeenCalledTimes(1);
    expect(keyboard.mock.calls[0][0].shiftKey).toBe(true);
    options.onClose();
    expect(select.value).toBe('target');
    expect(node.querySelector('select')).toBe(select);
});

test('icon picker keeps the source search listener and makes every icon keyboard operable', () => {
    const node = root('<div class="faQuery-container"><input class="faQuery" type="search" placeholder="Filter icons"></div><div class="faPicker"><div title="star" data-result="1"></div></div>');
    const input = node.querySelector('input');
    const icon = node.querySelector('[data-result]');
    const clicked = jest.fn();
    icon.addEventListener('click', clicked);
    const options = adapters.iconPickerOptions(node);
    expect(node.querySelector('input')).toBe(input);
    expect(icon.getAttribute('aria-label')).toBe('star');
    icon.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }));
    expect(clicked).toHaveBeenCalledTimes(1);
    // The search placeholder is blanked for the floating label, so the title must not read it afterwards.
    expect(options.title.trim()).not.toBe('');
    const okButton = document.createElement('button');
    okButton.className = 'popup-button-ok';
    options.onOpening({ dlg: document.createElement('dialog'), okButton });
    expect(okButton.classList.contains('is-plain')).toBe(true);
    expect(okButton.classList.contains('popup-button-ok')).toBe(true);
    options.onClose();
});

test('the Tabby downloader puts every input in an entry row and keeps its name, id and value for the caller', () => {
    const node = root(readFileSync(new URL('../../../public/scripts/templates/tabbyDownloader.html', import.meta.url), 'utf8')).firstElementChild;
    const names = ['hf_repo_id', 'revision', 'folder_name', 'hf_token', 'tabby_download_include', 'tabby_download_exclude'];
    const controls = names.map(name => node.querySelector(`[name="${name}"]`));
    controls[0].value = 'author/model';
    controls[4].value = '*.json\n*.txt';
    const options = adapters.tabbyDownloaderOptions(node);
    expect(options).toMatchObject({ tier: 'dialog', title: 'Download Model' });
    expect(names.map(name => node.querySelector(`[name="${name}"]`))).toEqual(controls);
    for (const control of controls) {
        expect(control.closest('.ds-row-entry')).not.toBeNull();
    }
    expect(controls.map(control => control.closest('.ds-row').querySelector('.ds-row-label').textContent.trim())).toEqual([
        'Repo ID', 'Revision', 'Output Folder Name', 'HF Token', 'Include Patterns', 'Exclude Patterns',
    ]);
    expect(controls.slice(4).every(control => control.closest('.ds-row--stacked'))).toBe(true);
    expect([...node.querySelectorAll('h3')].map(heading => heading.textContent)).toEqual(['Downloader Options']);
    expect(node.querySelector('a.notes-link')?.href).toContain('async-hf-downloader');
    expect(node.querySelector('[name="hf_repo_id"]').value).toBe('author/model');
    expect(node.querySelector('[name="tabby_download_include"]').value).toBe('*.json\n*.txt');
    options.onClose({ content: node });
});
