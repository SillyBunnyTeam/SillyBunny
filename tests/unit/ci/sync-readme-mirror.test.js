import { afterAll, describe, expect, test } from '@jest/globals';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeTmpDir } from '../../support/util/platform-capabilities.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const mirrorScriptSource = fs.readFileSync(path.join(repoRoot, 'scripts', 'sync-readme-mirror.sh'), 'utf8');
const tempRoot = fs.mkdtempSync(path.join(nativeTmpDir(), 'sb-readme-mirror-'));

/** Probes bash candidates against nativeTmpDir() because on Windows bare `bash` can resolve to the WSL alias ahead of Git Bash. */
function resolveBash() {
    const probePath = path.join(tempRoot, 'probe.sh');
    fs.writeFileSync(probePath, 'set -euo pipefail\nprintf ready\n');
    const candidates = [];

    if (process.platform === 'win32') {
        try {
            const gitExecPath = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim();
            candidates.push(path.resolve(gitExecPath, '..', '..', '..', 'bin', 'bash.exe'));
        } catch {
            // Git is optional.
        }
        try {
            candidates.push(...execFileSync('where.exe', ['bash'], { encoding: 'utf8' }).split(/\r?\n/));
        } catch {
            // where.exe exits non-zero when bash is not on PATH.
        }
    } else {
        candidates.push(process.env.BASH);
    }
    candidates.push('bash');

    for (const candidate of [...new Set(candidates.filter(Boolean))]) {
        try {
            const stdout = execFileSync(candidate, [probePath], {
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
            });
            if (stdout.trim() === 'ready') {
                return candidate;
            }
        } catch {
            continue;
        }
    }
    return null;
}

const bashExecutable = resolveBash();
if (!bashExecutable && process.platform === 'win32') {
    fs.rmSync(tempRoot, { recursive: true, force: true });
}
const describeWithBash = bashExecutable || process.platform !== 'win32' ? describe : describe.skip;

function runMirrorInTemp(readmeContents, mode = '--check', mirrorContents = null) {
    const workDir = fs.mkdtempSync(path.join(tempRoot, 'case-'));
    fs.mkdirSync(path.join(workDir, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(workDir, '.github'), { recursive: true });
    const scriptPath = path.join(workDir, 'scripts', 'sync-readme-mirror.sh');
    fs.writeFileSync(scriptPath, mirrorScriptSource);
    fs.writeFileSync(path.join(workDir, 'README.md'), readmeContents);
    if (mirrorContents !== null) {
        fs.writeFileSync(path.join(workDir, '.github', 'readme.md'), mirrorContents);
    }
    const result = spawnSync(bashExecutable, [scriptPath, mode], {
        cwd: workDir,
        encoding: 'utf8',
    });
    return { ...result, workDir };
}

afterAll(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
});

describeWithBash('scripts/sync-readme-mirror.sh', () => {
    test('keeps the repository README mirror in sync', () => {
        const result = spawnSync(bashExecutable, [path.join(repoRoot, 'scripts', 'sync-readme-mirror.sh'), '--check'], {
            cwd: repoRoot,
            encoding: 'utf8',
        });
        expect(result.status).toBe(0);
    });

    test('accepts root-relative paths, data URIs, comma URLs, angle brackets, double-backtick code and data-src attributes', () => {
        const readme = [
            '[guide](/docs/CONTRIBUTING.md) [angle](</docs/SUPPORT.md>) [anchor](#features)',
            '[wiki](https://en.wikipedia.org/wiki/Foo,_Bar) [mail](mailto:test@example.com)',
            '[ref]: </docs/my guide.md>',
            '``[code](docs/INLINE_CODE.md)``',
            'See [btn]`x`(optional)',
            '<img src="data:image/png;base64,iVBORw0KGgo=" data-src="relative/ignored.png">',
            '<img data-src="relative/ignored.png" srcset="/ok.png 1x, /ok1234567 2x">',
            '<a href="https://en.wikipedia.org/wiki/Foo,_Bar">Wiki</a>',
            '<source srcset="/ok.png 1x, data:image/png;base64,iVBORw0KGgo= 2x">',
            '<source srcset="https://cdn.example.com/w_400,q_auto/a.png 1x, https://cdn.example.com/w_800,q_auto/b.png 2x">',
            '',
        ].join('\n');

        const synced = runMirrorInTemp(readme, 'sync');
        expect(synced.status).toBe(0);
        const checked = spawnSync(bashExecutable, [path.join(synced.workDir, 'scripts', 'sync-readme-mirror.sh'), '--check'], {
            cwd: synced.workDir,
            encoding: 'utf8',
        });
        expect(checked.status).toBe(0);
    });

    test('reports out-of-sync mirror for a valid README', () => {
        const result = runMirrorInTemp('[guide](/docs/CONTRIBUTING.md)\n', '--check', 'stale\n');
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('README mirror is out of sync');
    });

    test('rejects non-root relative links, HTML attributes, srcset items and reference definitions, including after mismatched fences', () => {
        const readme = [
            '```md',
            '~~~',
            '[inside-fence](docs/IGNORED.md)',
            '```',
            '[after-fence](docs/AFTER.md)',
            '[spaced]( docs/SPACED.md )',
            'See ``foo ``` bar`` then [swallowed](docs/SWALLOWED.md) and `baz`.',
            '[ref-bad]: docs/REF.md',
            '<img SRC="screenshots/upper.png">',
            '<img src=screenshots/unquoted.png>',
            '<img alt="x"src="screenshots/adjacent.png">',
            '    <picture><source media="(prefers-color-scheme: dark)" srcset="screenshots/once.png 1x"></picture>',
            '<source srcset="data:image/png;base64,iVBORw0KGgo= 1x, screenshots/after-data.png 2x">',
            '<source srcset="/ok.png 1x, screenshots/bad.png 2x">',
            '',
        ].join('\n');

        const result = runMirrorInTemp(readme, '--check', '');
        expect(result.status).toBe(1);
        expect(result.stderr).not.toContain('docs/IGNORED.md');
        expect(result.stderr).toContain('docs/AFTER.md');
        expect(result.stderr).toContain('docs/SPACED.md');
        expect(result.stderr).toContain('docs/SWALLOWED.md');
        expect(result.stderr).toContain('docs/REF.md');
        expect(result.stderr).toContain('screenshots/upper.png');
        expect(result.stderr).toContain('screenshots/unquoted.png');
        expect(result.stderr).toContain('screenshots/adjacent.png');
        expect(result.stderr.match(/screenshots\/once\.png/g)).toHaveLength(1);
        expect(result.stderr).toContain('screenshots/after-data.png');
        expect(result.stderr).toContain('screenshots/bad.png');
    });

    test('refuses to overwrite .github/readme.md during sync when README.md has a non-root relative path', () => {
        const synced = runMirrorInTemp('[bad](docs/BAD.md)\n', 'sync', 'existing mirror\n');
        expect(synced.status).toBe(1);
        expect(synced.stderr).toContain('docs/BAD.md');
        expect(fs.readFileSync(path.join(synced.workDir, '.github', 'readme.md'), 'utf8')).toBe('existing mirror\n');
    });
});
