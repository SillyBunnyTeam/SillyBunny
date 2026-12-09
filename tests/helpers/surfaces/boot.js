/**
 * Boots the app for a surface run and opens a surface. For specs under `tests/audit/` that iterate over the registry.
 *
 * A run reads the seeded throwaway server (`seedServer()` in `fixtures.js`) and saves nothing: settings, chat and
 * character writes are answered by `bootApp(page, { writes: 'stubbed' })`, and the settings of the boot carry the
 * settings-side fixtures for the surface's `needs`.
 */

import { gunzipSync } from 'node:zlib';
import { applyVariant, densityInitScript } from '../surface-matrix.js';
import { assertIsolatedServer } from '../maintainer-server.js';
import { bootApp, reloadApp } from '../../support/app/boot.js';
import { applyAnswerFixtures, applySettingsFixtures } from './fixture-data.js';
import { SERVER_ADMIN_FIXED, SERVER_ADMIN_FIXED_ROUTE } from './server-admin-fixed.js';
import { seedFailuresOf } from './seed-guard.js';
import { labelPage, settle } from './settle.js';

const ARCHIVE_ORGANIZATION_FILE = '_sbca_organization.json';

/**
 * The Chats Archive keeps its saved views, folders and the view it last showed in a file on the server, which its search and
 * filters write half a second after any change. Left alone, the search of one surface is the filter of the next boot on the same
 * server, so the write is answered without happening, and the file reads as absent.
 * @param {import('@playwright/test').Page} page
 */
async function keepArchiveOrganizationOffServer(page) {
    await page.route('**/api/files/upload', route => {
        const request = route.request();
        const body = request.postDataBuffer();
        let name;
        try {
            name = JSON.parse((request.headers()['content-encoding'] === 'gzip' ? gunzipSync(body) : body).toString())?.name;
        } catch {
            return route.fallback();
        }
        return name === ARCHIVE_ORGANIZATION_FILE ? route.fulfill({ json: { path: `user/files/${ARCHIVE_ORGANIZATION_FILE}` } }) : route.fallback();
    });
    await page.route(`**/user/files/${ARCHIVE_ORGANIZATION_FILE}`, route => route.fulfill({ status: 404, body: 'Not found' }));
}

/**
 * Boots the app on the server at `baseURL` and waits until it is ready, in the cell of the matrix given by `variant`.
 * Must run inside a test, because the write guard reads the running test. It fails at once when the global setup could not
 * seed one of `needs`, and when the settings of the boot cannot be built, instead of waiting for the app to time out.
 * @param {import('@playwright/test').Page} page A page from a context built with `variantContextOptions(variant)`.
 * @param {string} baseURL
 * @param {{ variant?: Partial<import('../surface-matrix.js').Variant>, needs?: readonly string[] }} [options]
 */
export async function bootSurfaceApp(page, baseURL, { variant, needs = [] } = {}) {
    assertIsolatedServer(baseURL, 'Surface audit');
    const unseeded = Object.entries(seedFailuresOf(baseURL, needs));
    if (unseeded.length) {
        throw new Error(`Fixture data is missing, because seeding failed: ${unseeded.map(([need, message]) => `${need} (${message})`).join('; ')}`);
    }
    await keepArchiveOrganizationOffServer(page);
    await page.addInitScript(...densityInitScript(variant));
    // The page that shows the server's state reads the git state of the checkout, which differs between checkouts and moments.
    await page.route(SERVER_ADMIN_FIXED_ROUTE, route => route.fulfill({ json: SERVER_ADMIN_FIXED[new URL(route.request().url()).pathname] }));
    await bootApp(page, {
        writes: 'stubbed',
        settings: (settings, answer) => {
            applySettingsFixtures(settings, needs);
            applyAnswerFixtures(answer, needs);
        },
    });
    await finishBoot(page, variant);
}

/**
 * Puts a booted page in `variant`.
 * @param {import('@playwright/test').Page} page
 * @param {Partial<import('../surface-matrix.js').Variant> | undefined} variant
 */
async function finishBoot(page, variant) {
    // Scrolling is not an animation that `settle()` can see, so reads of a scroll position must not wait for a smooth one.
    await page.addStyleTag({ content: '*, *::before, *::after { scroll-behavior: auto !important; }' });
    await applyVariant(page, variant);
}

/**
 * Loads the app again on a page that `bootSurfaceApp()` booted, and puts it in `variant`. The routes and scripts of the boot
 * stay on the page. A surface that is captured in several cells on one page starts each cell from here, because the last state
 * of the cell before (a search that is typed, a filter that is set, a menu that is open) is still on the page, and an open step
 * that toggles a control would then undo it and wait for what never shows.
 * @param {import('@playwright/test').Page} page
 * @param {{ variant?: Partial<import('../surface-matrix.js').Variant> }} [options]
 */
export async function rebootSurfaceApp(page, { variant } = {}) {
    await reloadApp(page);
    await finishBoot(page, variant);
}

/**
 * Fails when an element that the surface's `ready` names is already shown in the booted page, before the open step ran: such a
 * `ready` is true without the surface, so it proves nothing about the open step. A surface that names its reason in `readyBeforeOpen`
 * (the app boots on it) is not proved.
 * @param {import('@playwright/test').Page} page
 * @param {import('./index.js').Surface} surface
 * @param {{ backend?: string, viewport?: string }} ctx
 */
export async function expectNotReadyYet(page, surface, ctx) {
    if (surface.readyBeforeOpen) {
        return;
    }
    const early = [];
    for (const selector of readySelectors(surface, ctx)) {
        if (await page.locator(selector).first().isVisible()) {
            early.push(selector);
        }
    }
    if (early.length) {
        throw new Error(`${surface.id}: ready ${early.map(selector => `"${selector}"`).join(', ')} is shown before the open step ran, so it does not prove that the step worked. Name an element that only the open surface shows, or say in readyBeforeOpen why the app shows it at boot.`);
    }
}

/**
 * Opens a surface, and one of its states when `stateId` is given (the surface is opened first, as the registry
 * defines states to open on top of it). Returns the root selector to measure. With `proveReady` the page must not
 * show the surface's `ready` elements before the open step runs (use it on a page that no earlier step has opened
 * anything on).
 * @param {import('@playwright/test').Page} page
 * @param {import('./index.js').Surface} surface
 * @param {{ stateId?: string, backend?: string, viewport?: string, proveReady?: boolean }} [options]
 * @returns {Promise<string>}
 */
export async function openSurface(page, surface, { stateId, backend, viewport, proveReady = false } = {}) {
    const ctx = { backend, viewport };
    const label = [surface.id, backend && `[${backend}]`, stateId && `state ${stateId}`].filter(Boolean).join(' ');
    labelPage(page, label);
    if (proveReady) {
        await expectNotReadyYet(page, surface, ctx);
    }
    await surface.open(page, ctx);
    if (stateId === undefined) {
        await settle(page, { root: surface.root });
        return surface.root;
    }
    const state = surface.states?.find(candidate => candidate.id === stateId);
    if (!state) {
        throw new Error(`${surface.id} has no state "${stateId}".`);
    }
    await state.open(page, ctx);
    await settle(page, { root: state.root ?? surface.root });
    return state.root ?? surface.root;
}

/**
 * The selectors that must be shown once a surface, or one of its states, is open: the `ready` of the surface, or for a
 * state its own `ready`; a state with neither `ready` nor `root` is the surface with more shown, so it keeps the surface's.
 * @param {import('./index.js').Surface} surface
 * @param {{ stateId?: string, backend?: string, viewport?: string }} [options]
 * @returns {string[]}
 */
export function readySelectors(surface, { stateId, backend, viewport } = {}) {
    const ctx = { backend, viewport };
    const state = stateId === undefined ? undefined : surface.states?.find(candidate => candidate.id === stateId);
    const declared = state === undefined ? surface.ready : state.ready ?? (state.root ? undefined : surface.ready);
    return [declared].flatMap(ready => {
        const value = typeof ready === 'function' ? ready(ctx) : ready;
        return value === undefined ? [] : [value].flat();
    });
}
