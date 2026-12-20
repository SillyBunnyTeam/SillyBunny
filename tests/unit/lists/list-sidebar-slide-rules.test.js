import { describe, expect, test } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listSidebarMarks } from '../../../public/scripts/sillybunny-editor/breakpoints.js';

const publicRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../public');
const CONTAINER = '@container sb-list-editor-sidebar';

/** The app's own stylesheets: the main sheet, the sheets of `css/` and the sheets of the bundled extensions. */
function listStylesheets() {
    const files = ['style.css', ...readdirSync(path.join(publicRoot, 'css')).filter(name => name.endsWith('.css') && !name.endsWith('.min.css')).map(name => `css/${name}`)];
    const walk = directory => {
        for (const entry of readdirSync(path.join(publicRoot, directory), { withFileTypes: true })) {
            const relative = `${directory}/${entry.name}`;
            if (entry.isDirectory()) {
                if (entry.name !== 'third-party') walk(relative);
            } else if (entry.name.endsWith('.css')) {
                files.push(relative);
            }
        }
    };
    walk('scripts/extensions');
    return files;
}

const squeeze = text => text.replace(/\s+/g, ' ').trim();

function splitSelectors(prelude) {
    const selectors = [];
    let depth = 0;
    let start = 0;
    for (let index = 0; index < prelude.length; index++) {
        if ('(['.includes(prelude[index])) depth++;
        else if (')]'.includes(prelude[index])) depth--;
        else if (prelude[index] === ',' && depth === 0) {
            selectors.push(prelude.slice(start, index));
            start = index + 1;
        }
    }
    return [...selectors, prelude.slice(start)].map(squeeze).filter(Boolean);
}

/** The style rules of a sheet, each with the at-rules around it, and the number of sidebar container blocks that were read. */
function readSheet(css) {
    const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = [];
    let blocks = 0;
    const walk = (start, end, atRules) => {
        let prelude = start;
        for (let index = start; index < end; index++) {
            if (text[index] === ';') prelude = index + 1;
            if (text[index] !== '{') continue;
            let depth = 1;
            let close = index + 1;
            for (; close < end && depth; close++) {
                if (text[close] === '{') depth++;
                else if (text[close] === '}') depth--;
            }
            const head = squeeze(text.slice(prelude, index));
            if (head.startsWith(CONTAINER)) blocks++;
            if (head.startsWith('@')) {
                walk(index + 1, close - 1, [...atRules, head]);
            } else {
                const declarations = text.slice(index + 1, close - 1).split('{')[0].split(';').map(squeeze).filter(Boolean).sort();
                rules.push({ selectors: splitSelectors(head), declarations, atRules });
            }
            index = close - 1;
            prelude = close;
        }
    };
    walk(0, text.length, []);
    return { rules, blocks, written: text.split(CONTAINER).length - 1 };
}

/** The mark that a slide gives a width condition of the sidebar, with the widths on both sides of its limit; null for another condition. */
function limitOf(condition) {
    const under = /^\(width < (\d+(?:\.\d+)?)px\)$/.exec(condition);
    if (under) return { mark: `under-${under[1]}`, inside: Number(under[1]) - 0.5, outside: Number(under[1]) };
    const max = /^\((?:max-width: |width <= )(\d+(?:\.\d+)?)px\)$/.exec(condition);
    return max ? { mark: `max-${max[1]}`, inside: Number(max[1]), outside: Number(max[1]) + 0.5 } : null;
}

/** The selectors of a rule on a mark, without the `:where()` that holds the mark. */
const unmarked = (rule, mark) => rule.selectors.map(selector => squeeze(selector.replace(new RegExp(`:where\\([^()]*\\[data-sliding~=(['"])${mark}\\1\\][^()]*\\)`), '')));
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

const sheets = listStylesheets().map(file => ({ file, ...readSheet(readFileSync(path.join(publicRoot, file), 'utf8')) }));
const containerRules = sheets.flatMap(({ file, rules }) => rules.flatMap(rule => {
    const container = rule.atRules.find(atRule => atRule.startsWith(CONTAINER));
    if (!container) return [];
    const condition = squeeze(container.slice(CONTAINER.length));
    return [{ ...rule, file, condition, limit: limitOf(condition), context: rule.atRules.filter(atRule => atRule !== container) }];
}));
const markedRules = sheets.flatMap(({ file, rules }) => rules
    .filter(rule => rule.selectors.some(selector => selector.includes('[data-sliding~=')))
    .map(rule => ({ ...rule, file })));
const isTwin = (marked, rule) => Boolean(rule.limit) && marked.file === rule.file && same(marked.atRules, rule.context)
    && same(marked.declarations, rule.declarations) && same(unmarked(marked, rule.limit.mark), rule.selectors);

describe('the container rules of a list sidebar and their twins in a slide', () => {
    test('every container block of the sidebar is read', () => {
        const sidebarSheets = sheets.filter(({ written }) => written > 0);
        expect(sidebarSheets.length).toBeGreaterThan(0);
        expect(sidebarSheets.map(({ file, blocks }) => ({ file, blocks }))).toEqual(sidebarSheets.map(({ file, written }) => ({ file, blocks: written })));
    });

    test.each(containerRules.map(rule => [`${rule.file} ${rule.condition}: ${rule.selectors.join(', ')}`, rule]))('%s', (_title, rule) => {
        // A slide can name only the conditions that `listSidebarMarks()` knows, so a rule on another condition would stop in a slide.
        expect({ condition: rule.condition, named: rule.limit !== null }).toEqual({ condition: rule.condition, named: true });
        expect({ width: rule.limit.inside, marks: listSidebarMarks(rule.limit.inside).split(' ') })
            .toEqual({ width: rule.limit.inside, marks: expect.arrayContaining([rule.limit.mark]) });
        expect(listSidebarMarks(rule.limit.outside).split(' ')).not.toContain(rule.limit.mark);
        const twins = markedRules.filter(marked => isTwin(marked, rule));
        expect({ mark: rule.limit.mark, twins: twins.length }).toEqual({ mark: rule.limit.mark, twins: 1 });
    });

    test('a rule on a mark is the twin of a container rule', () => {
        const orphans = markedRules.filter(marked => !containerRules.some(rule => isTwin(marked, rule)));
        expect(orphans.map(({ file, selectors }) => `${file}: ${selectors.join(', ')}`)).toEqual([]);
    });
});
