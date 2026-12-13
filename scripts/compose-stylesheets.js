import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// A composed sheet is one served file that `npm run stamp:css` writes from the numbered parts in the folder that has the
// sheet's name without `.css` (`css/sillybunny-tabs.css` is made from `css/sillybunny-tabs/010-*.css`, `020-*.css`, ...).
// The page still links one URL, so the number of requests does not change; the parts only split the source by concept.
// Paths are relative to `public/`.
export const COMPOSED_SHEETS = Object.freeze([
    'css/sillybunny-theme.css',
    'css/sillybunny-tabs.css',
    'css/sillybunny-settings.css',
]);

const PART_NAME = /^(\d{3})-[a-z0-9]+(?:-[a-z0-9]+)*\.css$/;
const MARKER = /^\/\* part: (\S+) \*\/\n/gm;
const HASH_LINE = /^\/\* Body hash: ([0-9a-f]{10}) \*\/\n/m;
const CONFLICT_MARKER = /^<{7} /m;
const HASH_LENGTH = 10;

/**
 * @typedef {object} ComposeProblem
 * @property {string} sheet Path of the composed sheet below `public/`.
 * @property {'stale' | 'edited' | 'unbalanced' | 'name' | 'duplicate' | 'empty'} kind `stale`: the sheet differs from its
 *   parts, and a write repairs it. `edited`: the sheet's own text no longer matches its hash, so a person changed the
 *   generated file; a write would lose that change, so it refuses. The other kinds are faults of a part, and a write cannot
 *   repair them.
 * @property {string} [part] The part that the problem is in, when one part is at fault.
 * @property {string} message
 */

export function partsDirectoryOf(sheet) {
    return sheet.replace(/\.css$/, '');
}

// A sheet saved with CRLF on Windows must hash identically to the LF text committed in git.
export function hashText(text) {
    return crypto.createHash('sha256').update(text.replace(/\r\n/g, '\n'), 'utf8').digest('hex').slice(0, HASH_LENGTH);
}

// CSS in the repository is LF text, and a Windows checkout may hold CRLF.
function readText(filePath) {
    return fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
}

/**
 * Finds what makes a part unfit to join with others: a brace that is not closed or closed twice, a comment or a string that
 * runs past the end, or a line that the compose step would read as the marker of another part.
 * @param {string} text
 * @returns {string | null} The first fault, or `null`.
 */
export function findBalanceFault(text) {
    let depth = 0;
    let index = 0;
    const line = position => text.slice(0, position).split('\n').length;

    while (index < text.length) {
        const char = text[index];
        if (char === '/' && text[index + 1] === '*') {
            const close = text.indexOf('*/', index + 2);
            if (close === -1) {
                return `the comment that starts on line ${line(index)} is not closed`;
            }
            index = close + 2;
        } else if (char === '"' || char === '\'') {
            let cursor = index + 1;
            while (cursor < text.length && text[cursor] !== char && text[cursor] !== '\n') {
                cursor += text[cursor] === '\\' ? 2 : 1;
            }
            if (text[cursor] !== char) {
                return `the string that starts on line ${line(index)} is not closed`;
            }
            index = cursor + 1;
        } else {
            if (char === '{') {
                depth++;
            } else if (char === '}' && --depth < 0) {
                return `the brace on line ${line(index)} closes nothing`;
            }
            index++;
        }
    }

    if (depth !== 0) {
        return `${depth} brace(s) stay open at the end`;
    }
    if (text.length > 0 && !text.endsWith('\n')) {
        return 'the text does not end with a line end';
    }
    if (new RegExp(MARKER.source, 'm').test(text)) {
        return 'a line has the form of a part marker';
    }
    return null;
}

function listParts(publicRoot, sheet, problems) {
    const directory = path.join(publicRoot, ...partsDirectoryOf(sheet).split('/'));
    let names = [];
    try {
        names = fs.readdirSync(directory).sort();
    } catch {
        // Reported below as an empty list.
    }

    const parts = [];
    const numbers = new Set();
    for (const name of names) {
        const match = PART_NAME.exec(name);
        if (!match) {
            problems.push({ sheet, kind: 'name', part: name, message: `${name} is not a part: a part is named NNN-name.css, with three digits and lowercase words` });
            continue;
        }
        if (numbers.has(match[1])) {
            problems.push({ sheet, kind: 'duplicate', part: name, message: `${name} has the number of another part` });
            continue;
        }
        numbers.add(match[1]);

        const text = readText(path.join(directory, name));
        const fault = text.length === 0 ? 'the part is empty' : findBalanceFault(text);
        if (fault) {
            problems.push({ sheet, kind: 'unbalanced', part: name, message: `${partsDirectoryOf(sheet)}/${name}: ${fault}` });
        }
        parts.push({ name, text });
    }

    if (parts.length === 0) {
        problems.push({ sheet, kind: 'empty', message: `${partsDirectoryOf(sheet)}/ holds no part` });
    }
    return parts;
}

function buildBody(parts) {
    return parts.map(part => `/* part: ${part.name} */\n${part.text}`).join('');
}

function bannerLineOf(sheet) {
    return `/* Generated by \`npm run stamp:css\` from the parts in ${partsDirectoryOf(sheet)}/. Edit a part, never this file. */\n`;
}

function buildSheet(sheet, parts) {
    const body = buildBody(parts);
    return `${bannerLineOf(sheet)}/* Body hash: ${hashText(body)} */\n${body}`;
}

/**
 * @returns {{ name: string, text: string }[] | null} `null` when the text has no generated header.
 */
function splitSheet(text) {
    const header = HASH_LINE.exec(text);
    if (!header) {
        return null;
    }
    const body = text.slice(header.index + header[0].length);
    const marks = [...body.matchAll(MARKER)];
    return marks.map((mark, position) => ({
        name: mark[1],
        text: body.slice(mark.index + mark[0].length, marks[position + 1]?.index ?? body.length),
    }));
}

/**
 * Says what is wrong with the composed sheet that is on disk, apart from a part that is itself at fault.
 * @returns {ComposeProblem | null}
 */
function compareWithDisk(sheet, onDisk, expected, parts) {
    if (onDisk === expected) {
        return null;
    }

    const header = onDisk === null ? null : HASH_LINE.exec(onDisk);
    const prefixOk = header !== null && onDisk.slice(0, header.index) === bannerLineOf(sheet);
    const recorded = header?.[1];
    const body = header ? onDisk.slice(header.index + header[0].length) : null;
    if (onDisk !== null && (!prefixOk || recorded === undefined || hashText(body) !== recorded)) {
        const segments = splitSheet(onDisk) ?? [];
        const byName = new Map(parts.map(part => [part.name, part.text]));
        const changed = segments.filter(segment => byName.has(segment.name) && byName.get(segment.name) !== segment.text).map(segment => segment.name);
        const where = changed.length > 0 ? ` The text of ${changed.join(', ')} differs from the part file.` : '';
        // `git checkout -- <path>` refuses a path that a merge or rebase left unmerged, so that case names the sides instead.
        const restore = CONFLICT_MARKER.test(onDisk)
            ? `take either side of the sheet with \`git checkout --ours -- public/${sheet}\` (or \`--theirs\`; a plain \`git checkout --\` refuses an unmerged path)`
            : `restore the sheet with \`git checkout -- public/${sheet}\``;
        return {
            sheet,
            kind: 'edited',
            part: changed[0],
            message: `${sheet} was edited by hand.${where} Make the change in the part under ${partsDirectoryOf(sheet)}/, ${restore}, then run \`npm run stamp:css\`.`,
        };
    }

    const segments = onDisk === null ? [] : splitSheet(onDisk) ?? [];
    const stalePart = parts.find((part, position) => segments[position]?.name !== part.name || segments[position].text !== part.text);
    return {
        sheet,
        kind: 'stale',
        part: stalePart?.name,
        message: `${sheet} is not made from its parts${stalePart ? ` (${stalePart.name} changed)` : ''}. Run \`npm run stamp:css\` to write it.`,
    };
}

/**
 * Checks that each composed sheet is the join of its parts, or writes it from them.
 * @param {string} publicRoot
 * @param {{ write?: boolean, sheets?: readonly string[] }} [options] `write` rewrites stale sheets once every sheet
 *   validates cleanly. It writes nothing to disk when any sheet was edited by hand or has a part fault. `sheets` is
 *   `COMPOSED_SHEETS`, and a test names others.
 * @returns {{ problems: ComposeProblem[], written: string[], texts: Map<string, string> }} `problems` holds blocking
 *   faults on a write (or all faults on a check), `written` lists the sheets that a write changed, and `texts` holds
 *   the composed text of each sheet whose parts have no fault.
 */
export function composeStylesheets(publicRoot, { write = false, sheets = COMPOSED_SHEETS } = {}) {
    const root = path.resolve(publicRoot);
    const problems = [];
    const written = [];
    const texts = new Map();
    const pendingWrites = [];

    for (const sheet of sheets) {
        const target = path.join(root, ...sheet.split('/'));
        // A tree that holds neither the sheet nor its parts has nothing to compose.
        if (!fs.existsSync(target) && !fs.existsSync(path.join(root, ...partsDirectoryOf(sheet).split('/')))) {
            continue;
        }

        const sheetProblems = [];
        const parts = listParts(root, sheet, sheetProblems);
        problems.push(...sheetProblems);
        if (sheetProblems.length > 0) {
            continue;
        }

        const expected = buildSheet(sheet, parts);
        texts.set(sheet, expected);
        const onDisk = fs.existsSync(target) ? readText(target) : null;
        const problem = compareWithDisk(sheet, onDisk, expected, parts);
        if (!problem) {
            continue;
        }

        if (write && problem.kind === 'stale') {
            pendingWrites.push({ sheet, target, expected });
        } else {
            problems.push(problem);
        }
    }

    // Write only when every sheet validated cleanly, so a failure on a later sheet never leaves earlier sheets half-updated.
    if (write && problems.length === 0) {
        for (const { sheet, target, expected } of pendingWrites) {
            fs.writeFileSync(target, expected);
            written.push(sheet);
        }
    }

    return { problems, written, texts };
}
