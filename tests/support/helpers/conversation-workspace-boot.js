import { bootApp } from '../app/boot.js';
import { uniquePersona } from './conversation-seed.js';
import { matchesAssetPath } from './frontend-asset-url.js';
import { fetchJsonOrSkip } from './route-fetch.js';
import { applyWelcomeSettings } from './welcome-dialog.js';

export async function bootConversationWorkspace(page, origin, stylesheetDelay = 0) {
    let settingsVersion = Date.now();
    const persona = uniquePersona();
    const readOnlyEndpoints = new Set([
        '/api/characters/all', '/api/characters/chats', '/api/groups/all', '/api/backgrounds/all',
        '/api/avatars/get', '/api/stats/get', '/api/secrets/read', '/api/users/me',
    ]);

    await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) {
            return route.abort();
        }
        if (url.pathname === '/api/extensions/discover') {
            const extensions = await fetchJsonOrSkip(route);
            if (!extensions) return;
            return route.fulfill({ json: extensions.filter(extension => !extension.name.startsWith('third-party/')) });
        }
        if (url.pathname === '/api/settings/save') {
            return route.fulfill({ json: { version: ++settingsVersion } });
        }
        if (stylesheetDelay && matchesAssetPath(url.pathname, '/css/sillybunny-conversation.css')) {
            await new Promise(resolve => setTimeout(resolve, stylesheetDelay));
            return route.fallback();
        }
        // The conversations are on the server of the test, which the specs reset and seed through the routes.
        if (readOnlyEndpoints.has(url.pathname) || url.pathname.startsWith('/api/tokenizers/') || url.pathname.startsWith('/api/sillybunny-conversation/')) {
            return route.fallback();
        }
        if (url.pathname.startsWith('/api/backends/')) {
            return route.fulfill({ json: { data: [] } });
        }
        if (url.pathname.startsWith('/api/') && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(route.request().method())) {
            return route.fulfill({ json: {} });
        }
        return route.fallback();
    });

    await bootApp(page, {
        writes: 'real',
        settings: (settings, answer) => {
            settings.firstRun = false;
            applyWelcomeSettings(settings);
            settings.user_avatar = persona;
            settings.power_user.auto_connect = false;
            answer.request_compression = { ...answer.request_compression, enabled: false };
        },
    });
}
