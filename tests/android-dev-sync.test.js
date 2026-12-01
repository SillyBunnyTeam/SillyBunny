import { describe, expect, test } from '@jest/globals';
import {
    buildAdbPushTarArgs,
    buildUstarTar,
    DEBUG_PACKAGE,
    normalizeSyncPath,
    parseArgs,
    REMOTE_CHECKOUT_REL,
} from '../scripts/android-dev-sync.js';

describe('Android USB web dev sync helper (APK-10)', () => {
    test('normalizeSyncPath allows frontend/server paths and blocks traversal or protected data paths', () => {
        expect(normalizeSyncPath('public/css/sillybunny-theme.css')).toBe('public/css/sillybunny-theme.css');
        expect(normalizeSyncPath('public\\scripts\\sillybunny-android-bridge.js')).toBe('public/scripts/sillybunny-android-bridge.js');
        expect(normalizeSyncPath('./src/server-startup.js')).toBe('src/server-startup.js');
        expect(normalizeSyncPath('server.js')).toBe('server.js');

        for (const bad of [
            '../secrets.json',
            'public/../data/default-user/secrets.json',
            'data/default-user/config.yaml',
            '.git/config',
            'node_modules/express/index.js',
            '.env',
            '/etc/passwd',
            'C:\\Windows\\win.ini',
            'android/app/build.gradle.kts',
            'README.md',
        ]) {
            expect(() => normalizeSyncPath(bad)).toThrow();
        }
    });

    test('buildAdbPushTarArgs strictly targets the debug package and files/SillyBunny checkout', () => {
        expect(buildAdbPushTarArgs()).toEqual([
            'exec-in',
            'run-as',
            DEBUG_PACKAGE,
            'tar',
            '-xf',
            '-',
            '-C',
            REMOTE_CHECKOUT_REL,
        ]);
        expect(DEBUG_PACKAGE.endsWith('.debug')).toBe(true);
        expect(buildAdbPushTarArgs({ serial: 'R5CX123456' }).slice(0, 2)).toEqual(['-s', 'R5CX123456']);
    });

    test('buildUstarTar produces a valid 512-byte-aligned POSIX ustar archive with exact checksum', () => {
        const content = Buffer.from('body { color: #fff; }\n', 'utf8');
        const tar = buildUstarTar([{ name: 'public/css/test.css', content }]);

        // 512 header + 512 padded content + 1024 zero trailer = 2048 bytes.
        expect(tar.length).toBe(2048);
        expect(tar.subarray(0, 19).toString('utf8')).toBe('public/css/test.css');
        expect(tar.subarray(257, 263).toString('ascii')).toBe('ustar\0');
        expect(tar.subarray(512, 512 + content.length).equals(content)).toBe(true);

        // Verify POSIX header checksum matches header bytes with checksum field treated as spaces.
        const recorded = parseInt(tar.subarray(148, 154).toString('ascii'), 8);
        let computed = 0;
        for (let i = 0; i < 512; i++) {
            computed += (i >= 148 && i < 156) ? 0x20 : tar[i];
        }
        expect(recorded).toBe(computed);
    });

    test('parseArgs handles push, serve-git, watch, files, port, and rejects invalid arguments', () => {
        expect(parseArgs(['push', '--files', 'public/index.html,src/util.js', '--watch', '--dry-run'])).toMatchObject({
            command: 'push',
            files: ['public/index.html', 'src/util.js'],
            watch: true,
            dryRun: true,
        });
        expect(parseArgs(['serve-git', '--port', '19000', '--serial', 'emu-5554'])).toMatchObject({
            command: 'serve-git',
            port: 19000,
            serial: 'emu-5554',
        });
        expect(() => parseArgs(['serve-git', '--port', '80'])).toThrow();
        expect(() => parseArgs(['unknown-cmd'])).toThrow();
    });
});
