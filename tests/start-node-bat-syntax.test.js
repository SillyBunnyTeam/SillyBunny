import { afterEach, describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temporaryRoots = [];

afterEach(() => {
    for (const root of temporaryRoots.splice(0)) {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

function skipWhitespace(line, pos) {
    let index = pos;
    while (index < line.length && (line[index] === ' ' || line[index] === '\t')) {
        index++;
    }
    return index;
}

function consumeBatchToken(line, pos, { stopAtDoubleEquals = false } = {}) {
    let index = pos;
    let inQuotes = false;
    let escaped = false;

    while (index < line.length) {
        const ch = line[index];
        if (escaped) {
            escaped = false;
            index++;
            continue;
        }
        if (ch === '^' && !inQuotes) {
            escaped = true;
            index++;
            continue;
        }
        if (ch === '"') {
            inQuotes = !inQuotes;
            index++;
            continue;
        }
        if (!inQuotes) {
            if (ch === ' ' || ch === '\t' || ch === '(' || ch === ')' || ch === '&' || ch === '|') {
                break;
            }
            if (stopAtDoubleEquals && line.startsWith('==', index)) {
                break;
            }
        }
        index++;
    }

    return index;
}

function consumeIfCondition(line, afterIfPos) {
    let pos = skipWhitespace(line, afterIfPos);

    // cmd.exe requires /I before NOT in IF headers.
    if (/^\/i(?=\s)/i.test(line.slice(pos))) {
        pos = skipWhitespace(line, pos + 2);
    }

    if (/^not(?=\s)/i.test(line.slice(pos))) {
        pos = skipWhitespace(line, pos + 3);
    }

    const unaryMatch = /^(?:exist|defined|errorlevel|cmdextversion)(?=\s)/i.exec(line.slice(pos));
    if (unaryMatch) {
        pos = skipWhitespace(line, pos + unaryMatch[0].length);
        return consumeBatchToken(line, pos);
    }

    pos = consumeBatchToken(line, pos, { stopAtDoubleEquals: true });
    pos = skipWhitespace(line, pos);

    if (line.startsWith('==', pos)) {
        pos = skipWhitespace(line, pos + 2);
        return consumeBatchToken(line, pos);
    }

    const cmpMatch = /^(?:equ|neq|lss|leq|gtr|geq)(?=\s)/i.exec(line.slice(pos));
    if (cmpMatch) {
        pos = skipWhitespace(line, pos + cmpMatch[0].length);
        return consumeBatchToken(line, pos);
    }

    return pos;
}

function consumeForHeader(line, afterForPos) {
    let pos = afterForPos;
    let inQuotes = false;
    let escaped = false;
    let foundInOpen = false;

    while (pos < line.length) {
        const ch = line[pos];
        if (escaped) {
            escaped = false;
            pos++;
            continue;
        }
        if (ch === '^' && !inQuotes) {
            escaped = true;
            pos++;
            continue;
        }
        if (ch === '"') {
            inQuotes = !inQuotes;
            pos++;
            continue;
        }
        if (!inQuotes) {
            const loopVarMatch = /^%%[^\s]+(?=\s)/.exec(line.slice(pos));
            if (loopVarMatch) {
                let lookahead = skipWhitespace(line, pos + loopVarMatch[0].length);
                const inMatch = /^in(?=\s|\()/i.exec(line.slice(lookahead));
                if (inMatch) {
                    lookahead = skipWhitespace(line, lookahead + inMatch[0].length);
                    if (line[lookahead] === '(') {
                        pos = lookahead + 1;
                        foundInOpen = true;
                        break;
                    }
                }
            }
        }
        pos++;
    }

    if (!foundInOpen) {
        return { error: 'malformed "for ... in (...)" header', nextPos: line.length };
    }

    inQuotes = false;
    escaped = false;
    let foundInClose = false;

    while (pos < line.length) {
        const ch = line[pos];
        if (escaped) {
            escaped = false;
            pos++;
            continue;
        }
        if (ch === '^' && !inQuotes) {
            escaped = true;
            pos++;
            continue;
        }
        if (ch === '"') {
            inQuotes = !inQuotes;
            pos++;
            continue;
        }
        if (!inQuotes && ch === ')') {
            pos++;
            foundInClose = true;
            break;
        }
        pos++;
    }

    if (!foundInClose) {
        return { error: 'unterminated "for ... in (...)" set', nextPos: line.length };
    }

    // In cmd.exe, an unescaped `)` inside `in (...)` closes the set immediately, so a missing `do` here indicates a syntax error.
    pos = skipWhitespace(line, pos);
    const doMatch = /^do(?=\s|\(|$)/i.exec(line.slice(pos));
    if (!doMatch) {
        return { error: 'expected "do" after "for ... in (...)"', nextPos: line.length };
    }

    return { error: null, nextPos: pos + doMatch[0].length };
}

/**
 * Finds unescaped parentheses that break cmd.exe compound blocks inside a .bat script.
 * In cmd.exe, a bare `)` inside an `if (...)` / `else (...)` block closes the enclosing
 * block immediately unless it is inside double quotes, escaped with `^`, or closes a
 * valid `for ... in (...)` set or inline parenthesized command group.
 * @param {string} source
 * @returns {{ errors: string[], finalDepth: number }}
 */
function inspectBatchBlockParentheses(source) {
    const lines = source.split(/\r?\n/);
    const errors = [];
    const blockStack = [];

    for (let index = 0; index < lines.length; index++) {
        const lineNumber = index + 1;
        const rawLine = lines[index];
        const trimmed = rawLine.trim();

        if (!trimmed) {
            continue;
        }

        // At top level, REM and :: lines cannot alter block nesting.
        // Inside a parenthesized block, cmd.exe still parses unescaped `)` on comment lines.
        if (blockStack.length === 0 && (/^::/.test(trimmed) || /^rem(?:\s|$)/i.test(trimmed))) {
            continue;
        }

        let inQuotes = false;
        let escaped = false;
        let seenNonWhitespace = false;
        let commandPosition = true;
        let inComment = false;

        for (let i = 0; i < rawLine.length; i++) {
            const ch = rawLine[i];

            if (escaped) {
                escaped = false;
                continue;
            }

            if (ch === '^' && !inQuotes) {
                escaped = true;
                continue;
            }

            if (ch === '"') {
                inQuotes = !inQuotes;
                seenNonWhitespace = true;
                commandPosition = false;
                continue;
            }

            if (inQuotes) {
                continue;
            }

            if (ch === ' ' || ch === '\t') {
                continue;
            }

            if (commandPosition && !inComment) {
                if (ch === '@') {
                    seenNonWhitespace = true;
                    continue;
                }

                if (ch === '(') {
                    const rest = rawLine.slice(i + 1).trim();
                    if (rest === '') {
                        blockStack.push('multiline');
                        break;
                    }
                    blockStack.push('inline');
                    seenNonWhitespace = true;
                    continue;
                }

                if (ch !== ')') {
                    const slice = rawLine.slice(i);

                    if (!seenNonWhitespace && /^::/.test(slice)) {
                        inComment = true;
                        commandPosition = false;
                        seenNonWhitespace = true;
                        i += 1;
                        continue;
                    }

                    if (/^rem(?:\s|$)/i.test(slice)) {
                        inComment = true;
                        commandPosition = false;
                        seenNonWhitespace = true;
                        i += 2;
                        continue;
                    }

                    // In cmd.exe, `echo(` uses `(` as the command delimiter rather than opening a nested block.
                    if (/^echo\(/i.test(slice)) {
                        commandPosition = false;
                        seenNonWhitespace = true;
                        i += 4;
                        continue;
                    }

                    if (/^if(?=\s)/i.test(slice)) {
                        seenNonWhitespace = true;
                        const nextPos = consumeIfCondition(rawLine, i + 2);
                        i = nextPos - 1;
                        continue;
                    }

                    if (/^for(?=[\s/])/i.test(slice)) {
                        seenNonWhitespace = true;
                        const parsed = consumeForHeader(rawLine, i + 3);
                        if (parsed.error) {
                            errors.push(`line ${lineNumber}: ${parsed.error}: ${trimmed}`);
                            break;
                        }
                        i = parsed.nextPos - 1;
                        continue;
                    }

                    commandPosition = false;
                    seenNonWhitespace = true;
                    continue;
                }
            }

            if (ch === '(') {
                if (blockStack.length > 0) {
                    errors.push(`line ${lineNumber}: unescaped "(" inside parenthesized block: ${trimmed}`);
                }
                seenNonWhitespace = true;
                continue;
            }

            if (ch === ')') {
                if (blockStack.length === 0) {
                    if (!seenNonWhitespace) {
                        errors.push(`line ${lineNumber}: unmatched ")": ${trimmed}`);
                    }
                    seenNonWhitespace = true;
                    continue;
                }

                const top = blockStack[blockStack.length - 1];
                if (top === 'inline') {
                    blockStack.pop();
                    seenNonWhitespace = true;
                    commandPosition = false;
                    const afterPos = skipWhitespace(rawLine, i + 1);
                    const elseMatch = /^else(?=\s|\(|$)/i.exec(rawLine.slice(afterPos));
                    if (elseMatch) {
                        i = afterPos + elseMatch[0].length - 1;
                        commandPosition = true;
                    }
                    continue;
                }

                const afterPos = skipWhitespace(rawLine, i + 1);
                const after = rawLine.slice(afterPos);
                const elseMatch = /^else(?=\s|\(|$)/i.exec(after);
                const isBlockCloser = !seenNonWhitespace && (after === '' || Boolean(elseMatch));
                if (!isBlockCloser) {
                    errors.push(`line ${lineNumber}: unescaped ")" inside parenthesized block prematurely closes block: ${trimmed}`);
                }
                blockStack.pop();
                seenNonWhitespace = true;
                if (isBlockCloser && elseMatch) {
                    i = afterPos + elseMatch[0].length - 1;
                    commandPosition = true;
                }
                continue;
            }

            if (!inComment) {
                if (ch === '|') {
                    if (rawLine[i + 1] === '|') {
                        i++;
                    }
                    commandPosition = true;
                    seenNonWhitespace = true;
                    continue;
                }

                // Skip handle-duplication redirections such as `2>&1` because `&` does not start a new command there.
                if (ch === '&' && rawLine[i - 1] !== '>' && rawLine[i - 1] !== '<') {
                    if (rawLine[i + 1] === '&') {
                        i++;
                    }
                    commandPosition = true;
                    seenNonWhitespace = true;
                    continue;
                }
            }

            seenNonWhitespace = true;
        }
    }

    if (blockStack.length !== 0) {
        errors.push(`unbalanced parenthesized blocks at EOF (depth=${blockStack.length})`);
    }

    return { errors, finalDepth: blockStack.length };
}

describe('Windows batch launcher parenthesized block syntax (#672)', () => {
    test.each(['Start-Node.bat', 'Start.bat', 'Start-Bun.bat'])(
        '%s escapes parentheses inside parenthesized if/else blocks',
        (fileName) => {
            const source = fs.readFileSync(path.join(repoRoot, fileName), 'utf8');
            const result = inspectBatchBlockParentheses(source);

            expect(result.errors).toEqual([]);
            expect(result.finalDepth).toBe(0);
        },
    );

    test('flags unescaped parentheses inside echo text within an if block (#672)', () => {
        const brokenBatch = [
            '@echo off',
            'if !errorlevel! neq 0 (',
            '    echo Entering SillyBunny (Node.js mode)...',
            ')',
            '',
        ].join('\r\n');

        const result = inspectBatchBlockParentheses(brokenBatch);

        expect(result.errors).toEqual(expect.arrayContaining([
            expect.stringContaining('line 3: unescaped "(" inside parenthesized block'),
            expect.stringContaining('line 3: unescaped ")" inside parenthesized block prematurely closes block'),
            expect.stringContaining('line 4: unmatched ")"'),
        ]));
    });

    test('flags unescaped parentheses inside echo( text within a nested parenthesized subshell', () => {
        const brokenBatch = [
            '@echo off',
            'if defined _boot_stamp (',
            '    (echo(hello (world))>"stamp"',
            ')',
            '',
        ].join('\r\n');

        const result = inspectBatchBlockParentheses(brokenBatch);

        expect(result.errors).toEqual(expect.arrayContaining([
            expect.stringContaining('line 3: unescaped "(" inside parenthesized block'),
            expect.stringContaining('line 3: unescaped ")" inside parenthesized block prematurely closes block'),
            expect.stringContaining('line 4: unmatched ")"'),
        ]));
    });

    test('accepts valid for-in clauses and parenthesized echo( redirections inside compound blocks', () => {
        const validBatch = [
            '@echo off',
            'if defined _boot_stamp (',
            '    for /f "delims=" %%I in (\'where node 2^>nul\') do if not defined RUNTIME_CMD set "RUNTIME_CMD=%%I"',
            '    for %%F in (%%P) do set "_files_state=!_files_state!;%%~P=%%~tF:%%~zF"',
            '    (echo(!_boot_stamp!)>"!_boot_stamp_file!"',
            ')',
            '',
        ].join('\r\n');

        const result = inspectBatchBlockParentheses(validBatch);

        expect(result.errors).toEqual([]);
        expect(result.finalDepth).toBe(0);
    });

    test('accepts if /i not before parenthesized blocks and rejects invalid if not /i ordering', () => {
        const validBatch = [
            '@echo off',
            'if /i not "!_mode!"=="node" (',
            '    echo bun',
            ')',
            '',
        ].join('\r\n');

        expect(inspectBatchBlockParentheses(validBatch)).toEqual({ errors: [], finalDepth: 0 });

        const invalidBatch = [
            '@echo off',
            'if not /i "!_mode!"=="bun" (',
            '    echo node',
            ')',
            '',
        ].join('\r\n');

        const invalidResult = inspectBatchBlockParentheses(invalidBatch);
        expect(invalidResult.errors).toEqual([
            expect.stringContaining('line 4: unmatched ")"'),
        ]);
    });

    test('flags unescaped parentheses on :: comment lines inside blocks while allowing them at top level', () => {
        const topLevelOnly = [
            '@echo off',
            ':: top-level note (with parens)',
            'echo ok',
            '',
        ].join('\r\n');

        expect(inspectBatchBlockParentheses(topLevelOnly)).toEqual({ errors: [], finalDepth: 0 });

        const brokenBatch = [
            '@echo off',
            'if defined _flag (',
            '    :: broken comment ) inside block',
            '    echo still inside',
            ')',
            '',
        ].join('\r\n');

        const result = inspectBatchBlockParentheses(brokenBatch);

        expect(result.errors).toEqual(expect.arrayContaining([
            expect.stringContaining('line 3: unescaped ")" inside parenthesized block prematurely closes block'),
            expect.stringContaining('line 5: unmatched ")"'),
        ]));
    });
});

const describeWin32 = process.platform === 'win32' ? describe : describe.skip;

describeWin32('Start-Node.bat runtime execution under cmd.exe (#672)', () => {
    function runStartNodeBat({ developmentProfile = false } = {}) {
        const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-start-node-bat-'));
        temporaryRoots.push(tempRoot);

        const appDir = path.join(tempRoot, 'app');
        const binDir = path.join(tempRoot, 'bin');
        fs.mkdirSync(path.join(appDir, 'scripts'), { recursive: true });
        fs.mkdirSync(path.join(appDir, 'src'), { recursive: true });
        fs.mkdirSync(binDir, { recursive: true });

        fs.copyFileSync(path.join(repoRoot, 'Start-Node.bat'), path.join(appDir, 'Start-Node.bat'));
        fs.writeFileSync(path.join(appDir, 'package-lock.json'), '{}\n', 'utf8');

        if (developmentProfile) {
            fs.mkdirSync(path.join(appDir, 'node_modules', 'eslint'), { recursive: true });
            fs.writeFileSync(path.join(appDir, 'node_modules', 'eslint', 'package.json'), '{}\n', 'utf8');
        }

        // Real node.exe executes these tiny JS stubs so Start-Node.bat enters the
        // `if !errorlevel! neq 0 (...)` block where the unescaped parentheses bug lived.
        fs.writeFileSync(path.join(appDir, 'scripts', 'dependency-state.js'), [
            'const action = process.argv[2];',
            'if (action === \'check\') process.exit(1);',
            'if (action === \'mark\') console.log(\'STUB_NODE_MARK \' + (process.argv[3] || \'\'));',
            '',
        ].join('\n'), 'utf8');

        fs.writeFileSync(path.join(appDir, 'src', 'server-init.js'), 'console.log(\'STUB_SERVER_INIT\');\n', 'utf8');
        fs.writeFileSync(path.join(appDir, 'server.js'), 'console.log(\'STUB_SERVER_LAUNCHED\');\n', 'utf8');

        fs.writeFileSync(path.join(binDir, 'npm.cmd'), [
            '@echo off',
            'echo STUB_NPM %*',
            'exit /b 0',
            '',
        ].join('\r\n'), 'utf8');

        const systemRoot = process.env.SystemRoot || 'C:\\Windows';
        const nodeDir = path.dirname(process.execPath);
        const env = {
            ComSpec: process.env.ComSpec || path.join(systemRoot, 'System32', 'cmd.exe'),
            SystemRoot: systemRoot,
            PATH: `${binDir};${nodeDir};${path.join(systemRoot, 'System32')}`,
            ProgramFiles: path.join(tempRoot, 'empty-pf'),
            'ProgramFiles(x86)': path.join(tempRoot, 'empty-pf86'),
            APPDATA: path.join(tempRoot, 'empty-appdata'),
            LocalAppData: path.join(tempRoot, 'empty-localappdata'),
            USERPROFILE: path.join(tempRoot, 'empty-profile'),
        };

        const spawnResult = spawnSync(env.ComSpec, ['/d', '/c', path.join(appDir, 'Start-Node.bat')], {
            cwd: appDir,
            env,
            input: '\r\n',
            encoding: 'utf8',
            timeout: 15_000,
        });

        const bootStampPath = path.join(appDir, 'node_modules', '.cache', '.sillybunny-boot-stamp');
        const bootStamp = fs.existsSync(bootStampPath) ? fs.readFileSync(bootStampPath, 'utf8').trim() : '';

        return { ...spawnResult, bootStamp };
    }

    test('executes the dependency-install block in production mode without cmd.exe syntax errors', () => {
        const result = runStartNodeBat({ developmentProfile: false });

        expect(result.error).toBeUndefined();
        expect(result.status).toBe(0);
        expect(result.stderr).not.toMatch(/was unexpected at this time/i);
        expect(result.stdout).toContain('Installing packages via npm (Node.js mode)...');
        expect(result.stdout).toContain('STUB_NPM ci --no-audit --no-fund --omit=dev --loglevel=error');
        expect(result.stdout).toContain('STUB_SERVER_INIT');
        expect(result.stdout).toContain('STUB_SERVER_LAUNCHED');
        expect(result.bootStamp).toMatch(/^v1;node-production;production;/);
    });

    test('executes the dependency-install block in development mode without cmd.exe syntax errors', () => {
        const result = runStartNodeBat({ developmentProfile: true });

        expect(result.error).toBeUndefined();
        expect(result.status).toBe(0);
        expect(result.stderr).not.toMatch(/was unexpected at this time/i);
        expect(result.stdout).toContain('Installing packages via npm including development tooling (Node.js mode)...');
        expect(result.stdout).toContain('STUB_NPM ci --no-audit --no-fund --loglevel=error');
        expect(result.stdout).toContain('STUB_SERVER_INIT');
        expect(result.stdout).toContain('STUB_SERVER_LAUNCHED');
        expect(result.bootStamp).toMatch(/^v1;node-development;production;/);
    });
});
