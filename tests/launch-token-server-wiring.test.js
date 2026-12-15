import fs from 'node:fs';

import { describe, expect, test } from '@jest/globals';

const source = fs.readFileSync(new URL('../src/server-main.js', import.meta.url), 'utf8');

describe('launch-token server wiring', () => {
    test('mounts only the enabled gate immediately after helmet and before other request middleware', () => {
        expect(source).toMatch(/import createLaunchTokenMiddleware, \{ LAUNCH_COOKIE_NAME \} from '\.\/middleware\/launchToken\.js';/);
        expect(source).toMatch(/app\.use\(helmet\(\{[\s\S]*?\}\)\);\s*\/\/[^\n]*\nconst launchTokenMiddleware = createLaunchTokenMiddleware\(\);\s*if \(launchTokenMiddleware\) \{\s*app\.use\(launchTokenMiddleware\);\s*\/\/[^\n]*\n\s*delete process\.env\.SILLYBUNNY_LAUNCH_TOKEN;\s*\}\s*app\.use\(getResponseCompressionMiddleware\(\)\);/);
        const mount = source.indexOf('app.use(launchTokenMiddleware);');
        for (const following of [
            'app.use(responseTime());',
            'app.use(express.json(',
            'app.use(cors(corsOptions));',
            'app.use(cookieSession(',
            'app.use(basicAuthMiddleware);',
            'app.use(whitelistMiddleware);',
            'app.use(setUserDataMiddleware);',
            'app.use(express.static(',
        ]) {
            expect(source.indexOf(following)).toBeGreaterThan(mount);
        }
    });

    test('protects only the launch-cookie name, before any expiration, only while the gate is enabled, and mounts after CSRF', () => {
        const csrfMiddlewareIndex = source.indexOf('app.use(csrfSyncProtection.csrfSynchronisedProtection);');
        const clearRouteIndex = source.indexOf('app.post(\'/api/cookies/clear\'');
        const clearRoute = source.slice(clearRouteIndex, source.indexOf('// Static files', clearRouteIndex));
        const protection = 'if (launchTokenMiddleware) {\n        cookieNames.delete(LAUNCH_COOKIE_NAME);\n    }';

        expect(csrfMiddlewareIndex).toBeGreaterThan(-1);
        expect(clearRouteIndex).toBeGreaterThan(csrfMiddlewareIndex);
        expect(clearRoute).toContain(protection);
        expect(clearRoute.indexOf(protection)).toBeGreaterThan(clearRoute.indexOf('const cookieNames = new Set(['));
        expect(clearRoute.indexOf(protection)).toBeLessThan(clearRoute.indexOf('for (const name of cookieNames)'));
        expect(clearRoute).toContain('request.session = null;');
        expect(clearRoute).toContain('response.cookie(name, \'\', options);');
        expect(clearRoute.match(/cookieNames\.delete\(/g)).toHaveLength(1);
    });

    test('mounts POST /__sillybunny/trim only under the launch-token gate before CSRF and flushes compile cache', () => {
        const trimIndex = source.indexOf('app.post(\'/__sillybunny/trim\'');
        const mountIndex = source.indexOf('app.use(launchTokenMiddleware);');
        const csrfIndex = source.indexOf('// CSRF Protection //');
        expect(trimIndex).toBeGreaterThan(mountIndex);
        expect(trimIndex).toBeLessThan(csrfIndex);
        expect(source).toMatch(/if \(launchTokenMiddleware\) \{\s*\/\/[^\n]*\n\s*app\.post\('\/__sillybunny\/trim'/);
        expect(source).toContain('if (request.headers.origin) {');
        expect(source).toContain('./node-compile-cache.js');
        expect(source).toContain('flushNodeCompileCache();');

        const serverEntry = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
        expect(serverEntry).toContain('./src/node-compile-cache.js');
        expect(serverEntry).toContain('enableNodeCompileCache();');
        expect(serverEntry.indexOf('enableNodeCompileCache();')).toBeLessThan(serverEntry.indexOf('./src/server-supervisor.js'));
        expect(source).toContain('serverEvents.on(\'memory_trim\'');
        expect(source).toContain('getDefaultStaticCompressionCache().clear();');
        expect(source).toContain('clearFrontendManifestCache();');
        expect(source).not.toContain('setImmediate(flushNodeCompileCache)');
    });

    test('service worker treats Android per-install *.localhost origins as loopback', () => {
        const swSource = fs.readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
        const match = swSource.match(/const SB_IPV4_LOOPBACK_RE = [^\n]+;\n[\s\S]*?function isLoopbackHost\(hostname\) \{[\s\S]*?\n\}/);
        expect(match).not.toBeNull();
        const isLoopbackHost = new Function(`${match[0]}\nreturn isLoopbackHost;`)();
        expect(isLoopbackHost('localhost')).toBe(true);
        expect(isLoopbackHost('sb-abcdefghijklmnopqrstuvwxyz.localhost')).toBe(true);
        expect(isLoopbackHost('127.0.0.1')).toBe(true);
        expect(isLoopbackHost('example.com')).toBe(false);
    });
});
