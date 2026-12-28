import { expect } from '@playwright/test';
import { gunzipSync } from 'node:zlib';
import { bootApp } from '../app/boot.js';
import { openPage, waitForPageOpened } from '../app/open.js';
import { fetchJsonOrSkip } from './route-fetch.js';

/**
 * @typedef {object} PersonaSession What a page has written, which its routes keep from the server.
 * @property {Record<string, any>[]} saved The settings of each save, oldest first.
 * @property {Set<string>} avatars Avatar files that exist for this page only.
 */

/** @type {WeakMap<import('@playwright/test').Page, PersonaSession>} */
const sessions = new WeakMap();

/**
 * Boots the app with settings saves and avatar files kept from the server.
 * @param {import('@playwright/test').Page} page
 * @param {{ library?: { avatar: string, name: string, title?: string, description?: string }[], settings?: (settings: Record<string, any>) => void }} [options] `library` adds personas to the one of the account.
 */
export async function bootWithPersonas(page, { library = [], settings: configureSettings } = {}) {
    const session = { saved: [], avatars: new Set(library.map(({ avatar }) => avatar)) };
    sessions.set(page, session);
    await page.route('**/api/settings/save', route => {
        const request = route.request();
        const body = request.headers()['content-encoding'] === 'gzip' ? gunzipSync(request.postDataBuffer()) : request.postDataBuffer();
        const payload = JSON.parse(body.toString());
        session.saved.push(payload);
        return route.fulfill({ json: { result: 'ok', version: payload._version + 1 } });
    });
    await page.route('**/api/avatars/get', async route => {
        const avatars = await fetchJsonOrSkip(route);
        if (!avatars) return;
        return route.fulfill({ json: [...avatars, ...session.avatars] });
    });
    await page.route('**/api/avatars/upload', route => {
        const path = route.request().postDataBuffer().toString('latin1').match(/name="overwrite_name"\r\n\r\n([^\r\n]+)/)?.[1];
        if (!path) throw new Error('Persona upload fixture requires an overwrite_name');
        session.avatars.add(path);
        return route.fulfill({ json: { path } });
    });
    await page.route('**/api/avatars/delete', route => {
        session.avatars.delete(route.request().postDataJSON().avatar);
        return route.fulfill({ json: { result: 'ok' } });
    });
    await bootApp(page, {
        writes: 'stubbed',
        settings: settings => {
            configureSettings?.(settings);
            for (const { avatar, name, title = '', description = '' } of library) {
                settings.power_user.personas = { ...settings.power_user.personas, [avatar]: name };
                settings.power_user.persona_descriptions = {
                    ...settings.power_user.persona_descriptions,
                    [avatar]: { description, title, position: 0, depth: 2, role: 0, lorebook: '', connections: [] },
                };
            }
        },
    });
}

export const savedSettings = page => sessions.get(page).saved;
export const sessionAvatars = page => sessions.get(page).avatars;

export const personaList = page => page.locator('#PersonaManagement .sb-persona-list');
/** A header button of the Personas tab, by the id of its action: `search`, `new`, `view`, `sort` or `more`. */
export const personaListButton = (page, id) => personaList(page).locator(`.sb-character-list__header [data-action-id="${id}"]`);
export const personaEntry = page => page.locator('.sb-persona-editor .sb-persona-entry');

export async function currentPersona(page) {
    return page.evaluate(async () => {
        const { user_avatar, getPersonaRecord } = await import('/scripts/personas.js');
        const record = getPersonaRecord(user_avatar);
        if (!record) throw new Error('The running instance needs a current persona for these tests');
        return record;
    });
}

export async function openPersonaList(page) {
    await openPage(page, 'characters:persona');
    const list = personaList(page);
    await expect(list).toBeVisible();
    await expect(list.getByRole('listitem').first()).toBeVisible();
    return list;
}

export async function openPersona(page, avatarId, section) {
    await page.evaluate(async options => {
        const { openPersonaEditor } = await import('/scripts/sillybunny-persona-editor.js');
        if (!await openPersonaEditor(options)) throw new Error('Could not open the requested persona');
    }, { avatarId, section });
    await waitForPageOpened(page, 'characters:editor');
    const entry = personaEntry(page);
    await expect(entry).toBeVisible();
    return entry;
}
