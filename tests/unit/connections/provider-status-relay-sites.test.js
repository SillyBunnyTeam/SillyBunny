import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from '@jest/globals';

const ENDPOINTS_DIR = fileURLToPath(new URL('../../../src/endpoints/', import.meta.url));

// Routes whose computed status is the route's own, never a provider's.
const OWN_STATUS_FILES = new Set([
    'backgrounds.js',
    'backups.js',
    'characters.js',
    'chats.js',
    'content-manager.js',
    'fish-audio.js',
    'provider-request.js',
    'server-admin.js',
    'sillybunny-bundled-themes.js',
    'sillybunny-conversation.js',
    'sillybunny-managed-content.js',
    'themes.js',
    'users-private.js',
    'users-public.js',
]);

function listFiles(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? listFiles(full) : entry.name.endsWith('.js') ? [full] : [];
    });
}

describe('routes that send a computed status', () => {
    // A provider's 401 sent as 401 makes the browser drop the Basic auth credentials of the app,
    // so a computed status in a route passes through getRelayedStatus() (src/util.js).
    // The behaviour itself is tested per route in the provider contract tests; this scan only finds a new route.
    test('send it through getRelayedStatus() unless the route owns the status', () => {
        const offenders = [];
        for (const file of listFiles(ENDPOINTS_DIR)) {
            if (OWN_STATUS_FILES.has(path.basename(file))) continue;
            fs.readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
                if (/\b(?:res|response|\w+Response)\.(?:status|sendStatus)\((?!\d)/.test(line) && !line.includes('getRelayedStatus(')) {
                    offenders.push(`${path.relative(ENDPOINTS_DIR, file)}:${index + 1}: ${line.trim()}`);
                }
            });
        }

        expect(offenders).toEqual([]);
    });
});
