import { describe, expect, test } from '@jest/globals';
import {
    assetRouteRegex,
    matchesAssetPath,
    normalizeAssetPathname,
    readRawPublicAsset,
} from '../../support/helpers/frontend-asset-url.js';

describe('frontend-asset-url helper', () => {
    test('normalizes hashed /frontend-assets/ URLs and pathnames to logical public paths', () => {
        expect(normalizeAssetPathname('http://127.0.0.1:4444/frontend-assets/scripts/sillybunny-about-123456abcdef.js?v=1'))
            .toBe('/scripts/sillybunny-about.js');
        expect(normalizeAssetPathname('/frontend-assets/css/sillybunny-character-editor-deadbeef0123.css'))
            .toBe('/css/sillybunny-character-editor.css');
        expect(normalizeAssetPathname('/scripts/sillybunny-about.js?v=1'))
            .toBe('/scripts/sillybunny-about.js');
        expect(normalizeAssetPathname('/frontend-assets/scripts/sillybunny-tabs/backend-panels.js?sb-retry=1'))
            .toBe('/scripts/sillybunny-tabs/backend-panels.js');
        expect(normalizeAssetPathname('/frontend-assets/scripts/not-a-hash-123.js'))
            .toBe('/scripts/not-a-hash-123.js');
    });

    test('matchesAssetPath accepts raw, hashed, and unhashed /frontend-assets/ fallback URLs without false positives', () => {
        expect(matchesAssetPath('http://127.0.0.1:8000/scripts/extensions/tts/index.js?v=2', '/scripts/extensions/tts/index.js')).toBe(true);
        expect(matchesAssetPath('http://127.0.0.1:8000/frontend-assets/scripts/extensions/tts/index-abcdef012345.js', 'scripts/extensions/tts/index.js')).toBe(true);
        expect(matchesAssetPath('http://127.0.0.1:8000/frontend-assets/scripts/extensions/tts/index.js?sb-retry=1', '/scripts/extensions/tts/index.js')).toBe(true);
        expect(matchesAssetPath('http://127.0.0.1:8000/scripts/extensions/tts/index-extra.js', '/scripts/extensions/tts/index.js')).toBe(false);
        expect(matchesAssetPath('http://127.0.0.1:8000/frontend-assets/scripts/not-a-hash-123.js', '/scripts/not-a-hash.js')).toBe(false);
    });

    test('assetRouteRegex matches raw, hashed, and unhashed /frontend-assets/ fallback URLs with or without query parameters', () => {
        const re = assetRouteRegex('/css/sillybunny-editor-shell.css');
        expect(re.test('http://127.0.0.1:8000/css/sillybunny-editor-shell.css')).toBe(true);
        expect(re.test('http://127.0.0.1:8000/css/sillybunny-editor-shell.css?v=20261125a')).toBe(true);
        expect(re.test('http://127.0.0.1:8000/frontend-assets/css/sillybunny-editor-shell-0123456789ab.css')).toBe(true);
        expect(re.test('http://127.0.0.1:8000/frontend-assets/css/sillybunny-editor-shell-0123456789ab.css?x=1')).toBe(true);
        expect(re.test('http://127.0.0.1:8000/frontend-assets/css/sillybunny-editor-shell.css?sb-retry=1')).toBe(true);
        expect(re.test('http://127.0.0.1:8000/css/sillybunny-editor-shell-0123456789ab.css')).toBe(false);
        expect(re.test('http://127.0.0.1:8000/frontend-assets/css/sillybunny-editor-shell-short.css')).toBe(false);
        expect(re.test('http://127.0.0.1:8000/other/css/sillybunny-editor-shell.css')).toBe(false);
        expect(re.test('http://127.0.0.1:8000/api/proxy?target=http://example.com/css/sillybunny-editor-shell.css')).toBe(false);

        const extensionless = assetRouteRegex('/v1.2/manifest');
        expect(extensionless.test('http://127.0.0.1:8000/v1.2/manifest')).toBe(true);
        expect(extensionless.test('http://127.0.0.1:8000/frontend-assets/v1.2/manifest-0123456789ab')).toBe(true);
        expect(extensionless.test('http://127.0.0.1:8000/frontend-assets/v1-0123456789ab.2/manifest')).toBe(false);
        expect(matchesAssetPath('/frontend-assets/v1.2/manifest-0123456789ab', '/v1.2/manifest')).toBe(true);
    });

    test('readRawPublicAsset reads unminified source files from public/', () => {
        const source = readRawPublicAsset('/scripts/sillybunny-splash.js');
        expect(source).toContain('var LOOP_FILES = {');
    });
});
