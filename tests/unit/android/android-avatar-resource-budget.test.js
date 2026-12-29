/* global globalThis */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import { JSDOM } from 'jsdom';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

import { setConfigFilePath } from '../../../src/util.js';
import { importScriptModule } from '../../support/util/script-harness.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const defaultConfigPath = path.join(repoRoot, 'default', 'config.yaml');
const defaultConfig = parse(fs.readFileSync(defaultConfigPath, 'utf8'));
const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));
const src = relative => fileURLToPath(new URL(`../../../src/${relative}`, import.meta.url));

setConfigFilePath(defaultConfigPath);

const MESSAGE_AVATAR_DOM = `
    <div id="chat"></div>
    <div id="message_template" hidden>
        <div class="mes">
            <div class="mesAvatarWrapper"><div class="avatar"><img src=""></div></div>
            <div class="mes_block">
                <div class="ch_name"><span class="name_text"></span></div>
                <div class="mes_text"></div>
            </div>
        </div>
    </div>
`;

const JSDOM_GLOBAL_KEYS = [
    'window',
    'document',
    'location',
    'navigator',
    'HTMLElement',
    'HTMLImageElement',
    'HTMLInputElement',
    'HTMLSelectElement',
    'HTMLTextAreaElement',
    'Element',
    'Node',
    'DocumentFragment',
    'Event',
    'CustomEvent',
    'MouseEvent',
    'DOMException',
    'localStorage',
    'sessionStorage',
    'getComputedStyle',
    'MutationObserver',
];

const EXTRA_CLEANUP_GLOBAL_KEYS = [
    '$',
    'jQuery',
    'toastr',
    'CSS',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'ResizeObserver',
    'IntersectionObserver',
];

async function withJsdomEnvironment(callback) {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
    const savedDescriptors = new Map();
    for (const key of [...JSDOM_GLOBAL_KEYS, ...EXTRA_CLEANUP_GLOBAL_KEYS]) {
        savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }
    for (const key of JSDOM_GLOBAL_KEYS) {
        Object.defineProperty(globalThis, key, {
            configurable: true,
            writable: true,
            value: dom.window[key],
        });
    }
    try {
        return await callback(dom);
    } finally {
        dom.window.close();
        for (const [key, descriptor] of savedDescriptors.entries()) {
            if (descriptor) {
                Object.defineProperty(globalThis, key, descriptor);
            } else {
                delete globalThis[key];
            }
        }
    }
}

async function fetchThumbnailAdminConfig() {
    jest.resetModules();
    const previousCliArgs = globalThis.COMMAND_LINE_ARGS;
    globalThis.COMMAND_LINE_ARGS = { configPath: defaultConfigPath };
    const { setConfigFilePath: setFreshConfig } = await import('../../../src/util.js');
    setFreshConfig(defaultConfigPath);
    await jest.unstable_mockModule(src('shutdown.js'), () => ({ requestGracefulExit: jest.fn() }));
    const { router: serverAdminRouter } = await import('../../../src/endpoints/server-admin.js');

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.user = { profile: { admin: true }, directories: {} };
        next();
    });
    app.use('/api/server-admin', serverAdminRouter);

    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    try {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/server-admin/config/thumbnail-settings/get`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
        });
        expect(response.status).toBe(200);
        return await response.json();
    } finally {
        globalThis.COMMAND_LINE_ARGS = previousCliArgs;
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
}

describe('Android avatar resource budget', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('chat message avatar images are viewport-aware and preserve originals for zoom', async () => {
        await withJsdomEnvironment(async () => {
            const mobileState = { value: false };
            const toggleZoomedAvatar = jest.fn();
            const fetchMock = jest.fn(async () => ({
                ok: true,
                status: 200,
                json: async () => ({}),
                text: async () => '',
            }));

            let loaded = null;
            try {
                loaded = await importScriptModule({
                    dom: MESSAGE_AVATAR_DOM,
                    fetch: fetchMock,
                    mocks: {
                        'scripts/RossAscends-mods.js': base => ({
                            ...base,
                            isMobile: () => mobileState.value,
                        }),
                        'scripts/sillybunny-avatar-viewer.js': {
                            toggleZoomedAvatar,
                        },
                    },
                });
                await loaded.runReady();

                loaded.script.characters.push({ name: 'Aster', avatar: 'Aster Hero.png' });
                loaded.script.setCharacterId(0);
                loaded.state.power_user.personas['user-default.png'] = 'Tester';

                const renderAndInspect = (mes, mobile) => {
                    mobileState.value = mobile;
                    const chatEl = document.getElementById('chat');
                    chatEl.innerHTML = '';
                    loaded.script.chat.length = 0;
                    loaded.script.chat.push(mes);
                    loaded.script.addOneMessage(mes, { forceId: 0 });
                    const mesEl = chatEl.querySelector('.mes');
                    const img = mesEl.querySelector('.avatar img');
                    return {
                        mesEl,
                        src: img.getAttribute('src'),
                        thumb: img.getAttribute('data-thumbnail-src'),
                        original: img.getAttribute('data-original-src'),
                        cssAvatar: mesEl.style.getPropertyValue('--sb-message-avatar'),
                        cssUrl: mesEl.style.getPropertyValue('--mes-avatar-url'),
                        cssThumb: mesEl.style.getPropertyValue('--mes-avatar-thumb-url'),
                    };
                };

                const desktopChar = renderAndInspect({ name: 'Aster', is_user: false, is_system: false, mes: 'Hi' }, false);
                expect(desktopChar.src).toBe('/thumbnail?type=avatar&file=Aster%20Hero.png');
                expect(desktopChar.thumb).toBe('/thumbnail?type=avatar&file=Aster%20Hero.png');
                expect(desktopChar.original).toBe('/characters/Aster%20Hero.png');
                expect(desktopChar.cssAvatar).toBe('url("/thumbnail?type=avatar&file=Aster%20Hero.png")');
                expect(desktopChar.cssUrl).toBe('url("/thumbnail?type=avatar&file=Aster%20Hero.png")');
                expect(desktopChar.cssThumb).toBe('url("/thumbnail?type=avatar&file=Aster%20Hero.png")');

                const mobileChar = renderAndInspect({ name: 'Aster', is_user: false, is_system: false, mes: 'Hi' }, true);
                expect(mobileChar.src).toBe('/thumbnail?type=avatar&file=Aster%20Hero.png&preset=mobile');
                expect(mobileChar.thumb).toBe('/thumbnail?type=avatar&file=Aster%20Hero.png&preset=mobile');
                expect(mobileChar.original).toBe('/characters/Aster%20Hero.png');
                expect(mobileChar.cssAvatar).toBe('url("/thumbnail?type=avatar&file=Aster%20Hero.png&preset=mobile")');

                loaded.$('#chat .mes .avatar').first().trigger('click');
                for (let i = 0; i < 40 && toggleZoomedAvatar.mock.calls.length < 1; i++) {
                    await new Promise(resolve => setImmediate(resolve));
                }
                expect(toggleZoomedAvatar).toHaveBeenCalledWith({
                    file: 'Aster Hero.png',
                    src: '/characters/Aster%20Hero.png',
                });

                toggleZoomedAvatar.mockClear();
                const mobileUser = renderAndInspect({ name: 'Tester', is_user: true, is_system: false, mes: 'Hello' }, true);
                expect(mobileUser.src).toBe('/thumbnail?type=persona&file=user-default.png&preset=mobile');
                expect(mobileUser.thumb).toBe('/thumbnail?type=persona&file=user-default.png&preset=mobile');
                expect(mobileUser.original).toBe('/User%20Avatars/user-default.png');

                loaded.$('#chat .mes .avatar').first().trigger('click');
                for (let i = 0; i < 40 && toggleZoomedAvatar.mock.calls.length < 1; i++) {
                    await new Promise(resolve => setImmediate(resolve));
                }
                expect(toggleZoomedAvatar).toHaveBeenCalledWith({
                    file: 'user-default.png',
                    src: '/User%20Avatars/user-default.png',
                });
            } finally {
                loaded?.cleanup();
            }
        });
    });

    test('avatar refresh cache busts both desktop and mobile thumbnail sources', async () => {
        await withJsdomEnvironment(async () => {
            const mobileState = { value: true };
            const fetchMock = jest.fn(async () => ({
                ok: true,
                status: 200,
                json: async () => ({}),
                text: async () => '',
            }));
            const refreshDom = `
                <div id="chat">
                    <div class="mes" id="desktop-mes">
                        <div class="avatar">
                            <img id="desktop-img"
                                src="/thumbnail?type=avatar&file=Aster%20Hero.png"
                                data-thumbnail-src="/thumbnail?type=avatar&file=Aster%20Hero.png"
                                data-original-src="/characters/Aster%20Hero.png" />
                        </div>
                    </div>
                    <div class="mes" id="mobile-mes">
                        <div class="avatar">
                            <img id="mobile-img"
                                src="/thumbnail?type=avatar&file=Aster%20Hero.png&preset=mobile"
                                data-thumbnail-src="/thumbnail?type=avatar&file=Aster%20Hero.png&preset=mobile"
                                data-original-src="/characters/Aster%20Hero.png" />
                        </div>
                    </div>
                </div>
                <img id="full-img" src="/characters/Aster%20Hero.png" />
                <img id="other-img"
                    src="/thumbnail?type=avatar&file=Other.png"
                    data-thumbnail-src="/thumbnail?type=avatar&file=Other.png"
                    data-original-src="/characters/Other.png" />
            `;

            let loaded = null;
            try {
                loaded = await importScriptModule({
                    dom: refreshDom,
                    fetch: fetchMock,
                    mocks: {
                        'scripts/RossAscends-mods.js': base => ({
                            ...base,
                            isMobile: () => mobileState.value,
                        }),
                    },
                });

                await loaded.script.refreshCharacterAvatar('Aster Hero.png');

                expect(fetchMock).toHaveBeenCalledWith('/thumbnail?type=avatar&file=Aster%20Hero.png', { method: 'GET', cache: 'reload' });
                expect(fetchMock).toHaveBeenCalledWith('/thumbnail?type=avatar&file=Aster%20Hero.png&preset=mobile', { method: 'GET', cache: 'reload' });
                expect(fetchMock).toHaveBeenCalledWith('/characters/Aster%20Hero.png', { method: 'GET', cache: 'reload' });

                const desktopImg = document.getElementById('desktop-img');
                expect(desktopImg.getAttribute('src')).toMatch(/^\/thumbnail\?type=avatar&file=Aster%20Hero\.png&t=\d+$/);
                expect(desktopImg.getAttribute('data-thumbnail-src')).toMatch(/^\/thumbnail\?type=avatar&file=Aster%20Hero\.png&t=\d+$/);
                expect(desktopImg.getAttribute('data-original-src')).toMatch(/^\/characters\/Aster%20Hero\.png\?t=\d+$/);

                const mobileImg = document.getElementById('mobile-img');
                expect(mobileImg.getAttribute('src')).toMatch(/^\/thumbnail\?type=avatar&file=Aster%20Hero\.png&preset=mobile&t=\d+$/);
                expect(mobileImg.getAttribute('data-thumbnail-src')).toMatch(/^\/thumbnail\?type=avatar&file=Aster%20Hero\.png&preset=mobile&t=\d+$/);
                expect(mobileImg.getAttribute('data-original-src')).toMatch(/^\/characters\/Aster%20Hero\.png\?t=\d+$/);

                const fullImg = document.getElementById('full-img');
                expect(fullImg.getAttribute('src')).toMatch(/^\/characters\/Aster%20Hero\.png\?t=\d+$/);

                const otherImg = document.getElementById('other-img');
                expect(otherImg.getAttribute('src')).toBe('/thumbnail?type=avatar&file=Other.png');
                expect(otherImg.getAttribute('data-original-src')).toBe('/characters/Other.png');

                const mobileMes = document.getElementById('mobile-mes');
                expect(mobileMes.style.getPropertyValue('--sb-message-avatar')).toMatch(
                    /^url\("\/thumbnail\?type=avatar&file=Aster%20Hero\.png&preset=mobile&t=\d+"\)$/,
                );

                mobileState.value = false;
                await loaded.script.refreshCharacterAvatar('Aster Hero.png');
                expect(mobileMes.style.getPropertyValue('--sb-message-avatar')).toMatch(
                    /^url\("\/thumbnail\?type=avatar&file=Aster%20Hero\.png&t=\d+"\)$/,
                );
            } finally {
                loaded?.cleanup();
            }
        });
    });

    test('desktop thumbnail defaults remain high quality', async () => {
        expect(defaultConfig.thumbnails.format).toBe('png');
        expect(defaultConfig.thumbnails.quality).toBe(100);
        expect(defaultConfig.thumbnails.dimensions.avatar).toEqual([864, 1280]);
        expect(defaultConfig.thumbnails.dimensions.persona).toEqual([864, 1280]);

        const { setConfigFilePath: setFreshConfig } = await import('../../../src/util.js');
        setFreshConfig(defaultConfigPath);
        const { getThumbnailDimensions } = await import('../../../src/endpoints/image-metadata.js');
        expect(getThumbnailDimensions().avatar).toEqual([864, 1280]);
        expect(getThumbnailDimensions().persona).toEqual([864, 1280]);

        const adminPayload = await fetchThumbnailAdminConfig();
        expect(adminPayload.recommended.format).toBe('png');
        expect(adminPayload.recommended.quality).toBe(100);
        expect(adminPayload.recommended.dimensions.avatar).toEqual([864, 1280]);
        expect(adminPayload.recommended.dimensions.persona).toEqual([864, 1280]);
    });

    test('mobile thumbnail defaults are kept for Android bandwidth/CPU savings', async () => {
        expect(defaultConfig.thumbnails.mobile.format).toBe('jpg');
        expect(defaultConfig.thumbnails.mobile.quality).toBeLessThanOrEqual(82);
        expect(defaultConfig.thumbnails.mobile.dimensions.avatar).toEqual([320, 480]);
        expect(defaultConfig.thumbnails.mobile.dimensions.persona).toEqual([320, 480]);

        const { setConfigFilePath: setFreshConfig } = await import('../../../src/util.js');
        setFreshConfig(defaultConfigPath);
        const { getThumbnailMobileDimensions } = await import('../../../src/endpoints/image-metadata.js');
        expect(getThumbnailMobileDimensions().avatar).toEqual([320, 480]);
        expect(getThumbnailMobileDimensions().persona).toEqual([320, 480]);

        const adminPayload = await fetchThumbnailAdminConfig();
        expect(adminPayload.recommendedMobile.format).toBe('jpg');
        expect(adminPayload.recommendedMobile.quality).toBe(82);
        expect(adminPayload.recommendedMobile.dimensions.avatar).toEqual([320, 480]);
        expect(adminPayload.recommendedMobile.dimensions.persona).toEqual([320, 480]);

        const dom = new JSDOM('<!doctype html><html><body></body></html>');
        const previous = {
            window: globalThis.window,
            document: globalThis.document,
            HTMLElement: globalThis.HTMLElement,
            HTMLInputElement: globalThis.HTMLInputElement,
            HTMLSelectElement: globalThis.HTMLSelectElement,
            HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
            Node: globalThis.Node,
        };
        Object.assign(globalThis, {
            window: dom.window,
            document: dom.window.document,
            HTMLElement: dom.window.HTMLElement,
            HTMLInputElement: dom.window.HTMLInputElement,
            HTMLSelectElement: dom.window.HTMLSelectElement,
            HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
            Node: dom.window.Node,
        });
        try {
            jest.resetModules();
            await jest.unstable_mockModule(pub('lib.js'), () => ({ yaml: { parse: jest.fn() } }));
            await jest.unstable_mockModule(pub('scripts/sillybunny-editor/dialog.js'), () => ({ openAlert: jest.fn() }));
            await jest.unstable_mockModule(pub('scripts/sillybunny-editor/list-shell.js'), () => ({ loadListEditorStyles: jest.fn() }));
            await jest.unstable_mockModule(pub('scripts/sillybunny-editor/select-row.js'), () => ({
                createSelectRow: ({ select }) => ({ row: select, setDisabled: jest.fn(), sync: jest.fn() }),
            }));
            await jest.unstable_mockModule(pub('scripts/i18n.js'), () => createI18nMock());
            await jest.unstable_mockModule(pub('scripts/sillybunny-install-notice.js'), () => ({ isUpdateCheckOn: () => true, setUpdateCheckOn: jest.fn() }));

            const { createServerTools } = await import('../../../public/scripts/sillybunny-server-tools.js');
            const tools = createServerTools({
                createElement: (tag, { className = '', text = '', attrs = {} } = {}) => {
                    const el = document.createElement(tag);
                    if (className) el.className = className;
                    if (text) el.textContent = text;
                    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
                    return el;
                },
                createShellPanel: () => {
                    const panel = document.createElement('div');
                    const scroller = document.createElement('div');
                    panel.appendChild(scroller);
                    return { panel, scroller };
                },
                hasServerReturnedAfterRestart: () => false,
                isShellOpen: () => true,
                isShellTabOpen: () => true,
                setButtonDisabled: jest.fn(),
                setServerAdminMessage: jest.fn(),
                setServerAdminPill: jest.fn(),
                wait: async () => {},
                waitForAuthorizedRequestHeaders: async () => ({}),
            });

            const { panel } = tools.buildServerAdminPanel('thumbnails');
            expect(panel.textContent).toContain('Mobile Preset');
            expect(panel.textContent).toContain('Enable the mobile preset to serve smaller JPG thumbnails to phone-sized screens');
        } finally {
            dom.window.close();
            for (const [key, value] of Object.entries(previous)) {
                if (value === undefined) delete globalThis[key];
                else globalThis[key] = value;
            }
        }
    });

    test('client exposes a viewport-aware thumbnail URL helper', async () => {
        await withJsdomEnvironment(async () => {
            const mobileState = { value: false };
            let loaded = null;
            try {
                loaded = await importScriptModule({
                    mocks: {
                        'scripts/RossAscends-mods.js': base => ({
                            ...base,
                            isMobile: () => mobileState.value,
                        }),
                    },
                });

                expect(loaded.script.getMobileThumbnailUrl('avatar', 'Aster Hero.png'))
                    .toBe('/thumbnail?type=avatar&file=Aster%20Hero.png&preset=mobile');
                expect(loaded.script.getMobileThumbnailUrl('persona', 'My Persona.png', true))
                    .toMatch(/^\/thumbnail\?type=persona&file=My%20Persona\.png&preset=mobile&t=\d+$/);

                mobileState.value = false;
                expect(loaded.script.getThumbnailUrlForViewport('avatar', 'Aster Hero.png'))
                    .toBe('/thumbnail?type=avatar&file=Aster%20Hero.png');
                expect(loaded.script.getThumbnailUrlForViewport('avatar', 'Aster Hero.png', true))
                    .toMatch(/^\/thumbnail\?type=avatar&file=Aster%20Hero\.png&t=\d+$/);

                mobileState.value = true;
                expect(loaded.script.getThumbnailUrlForViewport('avatar', 'Aster Hero.png'))
                    .toBe('/thumbnail?type=avatar&file=Aster%20Hero.png&preset=mobile');
                expect(loaded.script.getThumbnailUrlForViewport('persona', 'My Persona.png', true))
                    .toMatch(/^\/thumbnail\?type=persona&file=My%20Persona\.png&preset=mobile&t=\d+$/);
            } finally {
                loaded?.cleanup();
            }
        });
    });

    test('cached thumbnails report their encoded image type instead of original filename extension', async () => {
        jest.resetModules();
        const { setConfigFilePath: setFreshConfig } = await import('../../../src/util.js');
        setFreshConfig(defaultConfigPath);
        const { publicRouter } = await import('../../../src/endpoints/thumbnails.js');

        const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-thumb-mime-'));
        const directories = {
            characters: path.join(tempRoot, 'characters'),
            thumbnailsAvatar: path.join(tempRoot, 'thumbnails', 'avatar'),
            thumbnailsAvatarMobile: path.join(tempRoot, 'thumbnails', 'avatar-mobile'),
        };
        for (const dir of Object.values(directories)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
        const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
        fs.writeFileSync(path.join(directories.characters, 'avatar.png'), pngBytes);
        fs.writeFileSync(path.join(directories.thumbnailsAvatarMobile, 'avatar.png'), jpegBytes);
        fs.writeFileSync(path.join(directories.characters, 'avatar.jpg'), jpegBytes);
        fs.writeFileSync(path.join(directories.thumbnailsAvatar, 'avatar.jpg'), pngBytes);

        const app = express();
        app.use((req, _res, next) => {
            req.user = { directories };
            next();
        });
        app.use('/thumbnail', publicRouter);

        const server = await new Promise(resolve => {
            const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
        });
        const openSyncSpy = jest.spyOn(fs, 'openSync');
        const readSyncSpy = jest.spyOn(fs, 'readSync');
        try {
            const port = server.address().port;
            const mobileResponse = await fetch(`http://127.0.0.1:${port}/thumbnail?type=avatar&file=avatar.png&preset=mobile`);
            expect(mobileResponse.status).toBe(200);
            expect(mobileResponse.headers.get('content-type')).toMatch(/image\/jpeg/i);

            const desktopResponse = await fetch(`http://127.0.0.1:${port}/thumbnail?type=avatar&file=avatar.jpg`);
            expect(desktopResponse.status).toBe(200);
            expect(desktopResponse.headers.get('content-type')).toMatch(/image\/png/i);

            // Header sniffing must stay asynchronous rather than blocking the event loop with sync file descriptors.
            expect(openSyncSpy).not.toHaveBeenCalled();
            expect(readSyncSpy).not.toHaveBeenCalled();
        } finally {
            openSyncSpy.mockRestore();
            readSyncSpy.mockRestore();
            await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });
});
