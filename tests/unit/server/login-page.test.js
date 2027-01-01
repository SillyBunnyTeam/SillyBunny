/** @jest-environment jsdom */
/* global globalThis */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { stylesheetHref } from '../../support/util/stylesheet-keys.js';

const root = fileURLToPath(new URL('../../../public/', import.meta.url));
const html = readFileSync(path.join(root, 'login.html'), 'utf8');
const css = readFileSync(path.join(root, 'css', 'login.css'), 'utf8');
const jquerySource = readFileSync(path.join(root, 'lib', 'jquery-3.5.1.min.js'), 'utf8');

function extractBodyHtml(documentHtml) {
    const match = documentHtml.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    if (!match) throw new Error('Missing body in login.html');
    return match[1].replace(/<script[\s\S]*?<\/script>/gi, '');
}

async function flushMicrotasks() {
    for (let turn = 0; turn < 8; turn += 1) {
        await Promise.resolve();
    }
}

describe('the login page', () => {
    afterEach(() => {
        document.body.innerHTML = '';
        delete globalThis.fetch;
        jest.restoreAllMocks();
        jest.resetModules();
    });

    test('keeps every field, button and handler target that login.js queries', () => {
        for (const id of [
            'userList', 'handleEntryBlock', 'userHandle', 'passwordEntryBlock', 'userPassword', 'recoverPassword',
            'loginButton', 'passwordRecoveryBlock', 'recoveryCode', 'newPassword', 'sendRecovery', 'cancelRecovery',
            'errorMessage', 'normalLoginPrompt', 'discreetLoginPrompt', 'shadow_popup',
        ]) {
            expect(html).toContain(`id="${id}"`);
        }
    });

    test('announces a failure, and renders user cards as keyboard-activatable buttons', async () => {
        expect(html).toContain('<div class="neutral_warning" id="errorMessage" role="alert"></div>');

        jest.resetModules();
        jest.spyOn(console, 'log').mockImplementation(() => {});
        (0, eval)(jquerySource);
        document.body.innerHTML = extractBodyHtml(html);

        const loginRequests = [];
        globalThis.fetch = jest.fn(async (url, options = {}) => {
            if (url === '/csrf-token') {
                return { ok: true, status: 200, json: async () => ({ token: 'csrf-123' }) };
            }
            if (url === '/api/users/list') {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ([
                        { handle: 'alice', name: 'Alice', avatar: '/img/alice.png', password: true },
                        { handle: 'bob', name: 'Bob', avatar: '/img/bob.png', password: false },
                    ]),
                };
            }
            if (url === '/api/users/login') {
                loginRequests.push(JSON.parse(options.body));
                return { ok: false, status: 403, json: async () => ({ error: 'Invalid credentials' }) };
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });

        await jest.unstable_mockModule(fileURLToPath(new URL('../../../public/scripts/a11y.js', import.meta.url)), () => ({
            initAccessibility: jest.fn(),
        }));

        await import('../../../public/scripts/login.js');
        await flushMicrotasks();

        const cards = [...document.querySelectorAll('#userList .userSelect')];
        expect(cards).toHaveLength(2);
        for (const card of cards) {
            expect(card.getAttribute('role')).toBe('button');
            expect(card.getAttribute('tabindex')).toBe('0');
            expect(card.querySelector('img').getAttribute('alt')).toBe('');
        }

        const enterEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
        cards[0].dispatchEvent(enterEvent);
        expect(enterEvent.defaultPrevented).toBe(true);
        expect(document.getElementById('passwordEntryBlock').style.display).not.toBe('none');

        const spaceEvent = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
        cards[1].dispatchEvent(spaceEvent);
        await flushMicrotasks();

        expect(spaceEvent.defaultPrevented).toBe(true);
        expect(loginRequests).toEqual([{ handle: 'bob', password: '' }]);
        expect(document.getElementById('errorMessage').textContent).toBe('Invalid credentials');
    });

    test('reads a new CSRF token before a recovery request, because a sign-in in another tab ended the one the page loaded', async () => {
        jest.resetModules();
        jest.spyOn(console, 'log').mockImplementation(() => {});
        (0, eval)(jquerySource);
        document.body.innerHTML = extractBodyHtml(html);

        let tokenRequests = 0;
        const recoverRequests = [];
        globalThis.fetch = jest.fn(async (url, options = {}) => {
            if (url === '/csrf-token') {
                return { ok: true, status: 200, json: async () => ({ token: `csrf-${++tokenRequests}` }) };
            }
            if (url === '/api/users/list') {
                return { ok: true, status: 200, json: async () => ([{ handle: 'alice', name: 'Alice', avatar: '/img/alice.png', password: true }]) };
            }
            if (url === '/api/users/recover-step1' || url === '/api/users/recover-step2') {
                recoverRequests.push([url, options.headers['X-CSRF-Token']]);
                return { ok: true, status: 200, json: async () => ({}) };
            }
            if (url === '/api/users/login') {
                return { ok: false, status: 400, json: async () => ({ error: 'The password was not accepted' }) };
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });
        await jest.unstable_mockModule(fileURLToPath(new URL('../../../public/scripts/a11y.js', import.meta.url)), () => ({
            initAccessibility: jest.fn(),
        }));

        await import('../../../public/scripts/login.js');
        await flushMicrotasks();
        document.querySelector('#userList .userSelect').dispatchEvent(new MouseEvent('click', { bubbles: true }));
        document.getElementById('recoverPassword').dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await flushMicrotasks();
        document.getElementById('recoveryCode').value = '123456';
        document.getElementById('newPassword').value = 'new-password';
        document.getElementById('sendRecovery').dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await flushMicrotasks();

        expect(recoverRequests).toEqual([
            ['/api/users/recover-step1', 'csrf-2'],
            ['/api/users/recover-step2', 'csrf-3'],
        ]);
    });

    test('shows an error when the token of a recovery request cannot be read', async () => {
        jest.resetModules();
        jest.spyOn(console, 'log').mockImplementation(() => {});
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
        (0, eval)(jquerySource);
        document.body.innerHTML = extractBodyHtml(html);

        let tokenRequests = 0;
        globalThis.fetch = jest.fn(async (url) => {
            if (url === '/csrf-token') {
                if (++tokenRequests === 1) {
                    return { ok: true, status: 200, json: async () => ({ token: 'csrf-1' }) };
                }
                throw new Error('The token request failed');
            }
            if (url === '/api/users/list') {
                return { ok: true, status: 200, json: async () => ([{ handle: 'alice', name: 'Alice', avatar: '/img/alice.png', password: true }]) };
            }
            throw new Error(`Unexpected fetch: ${url}`);
        });
        await jest.unstable_mockModule(fileURLToPath(new URL('../../../public/scripts/a11y.js', import.meta.url)), () => ({
            initAccessibility: jest.fn(),
        }));

        await import('../../../public/scripts/login.js');
        await flushMicrotasks();
        document.querySelector('#userList .userSelect').dispatchEvent(new MouseEvent('click', { bubbles: true }));
        document.getElementById('recoverPassword').dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await flushMicrotasks();

        expect(document.getElementById('errorMessage').textContent).toBe('Error: The token request failed');
        expect(consoleError).toHaveBeenCalled();
    });

    describe('when the art cannot start', () => {
        const artModule = fileURLToPath(new URL('../../../public/scripts/sillybunny-login-art.js', import.meta.url));

        async function openWithArt(factory) {
            jest.resetModules();
            jest.spyOn(console, 'log').mockImplementation(() => {});
            const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
            (0, eval)(jquerySource);
            document.body.innerHTML = extractBodyHtml(html);
            globalThis.fetch = jest.fn(async (url) => {
                if (url === '/csrf-token') return { ok: true, status: 200, json: async () => ({ token: 'csrf-123' }) };
                if (url === '/api/users/list') {
                    return { ok: true, status: 200, json: async () => ([{ handle: 'alice', name: 'Alice', avatar: '/img/alice.png', password: true }]) };
                }
                throw new Error(`Unexpected fetch: ${url}`);
            });
            await jest.unstable_mockModule(fileURLToPath(new URL('../../../public/scripts/a11y.js', import.meta.url)), () => ({ initAccessibility: jest.fn() }));
            await jest.unstable_mockModule(artModule, factory);
            await import('../../../public/scripts/login.js');
            await flushMicrotasks();
            return warn;
        }

        test('lists the accounts and opens the password field when mounting the art throws', async () => {
            const warn = await openWithArt(() => ({ mountLoginArt: () => { throw new Error('mount failed'); } }));

            const card = document.querySelector('#userList .userSelect');
            expect(card).not.toBeNull();
            card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
            expect(document.getElementById('passwordEntryBlock').style.display).not.toBe('none');
            expect(warn).toHaveBeenCalled();
        });

        test('lists the accounts when the art module does not load', async () => {
            const warn = await openWithArt(() => { throw new Error('404'); });

            expect(document.querySelectorAll('#userList .userSelect')).toHaveLength(1);
            expect(warn).toHaveBeenCalled();
        });
    });

    test('has an illustration slot that assistive technology skips', () => {
        const slot = html.match(/<div id="loginArt"[^>]*>/)?.[0] ?? '';
        expect(slot).toContain('class="sbHomeArt"');
        expect(slot).toContain('data-sb-art-placeholder="login-both"');
        expect(slot).toContain('aria-hidden="true"');
    });

    test('loads login.css under one key, and the stylesheet that the page loads declares its own tokens', () => {
        expect(html).toContain(stylesheetHref('css/login.css'));
        expect(html).not.toContain('sillybunny-theme.css');
        for (const token of ['--sb-radius-control', '--sb-radius-alert', '--sb-accent', '--sb-focus-ring-inset', '--sb-login-dialog']) {
            expect(css).toContain(`${token}:`);
        }
    });

    test('follows the system colour scheme and handles forced colours', () => {
        expect(css).toContain('@media (prefers-color-scheme: light)');
        expect(css).toContain('@media (forced-colors: active)');
        expect(html).toContain('@media (prefers-color-scheme: light)');
    });

    test('draws every hover fill inside a hover media query and every motion rule behind a reduced-motion guard', () => {
        expect(css).toContain('@media (hover: hover)');
        expect(css).toContain('@media (prefers-reduced-motion: no-preference)');
        expect(css).toContain('@media (prefers-reduced-motion: reduce)');
        expect(css).not.toMatch(/text-transform|letter-spacing|font-style:\s*italic/);
    });
});
