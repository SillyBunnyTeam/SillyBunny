import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from '@jest/globals';
import {
    BASELINE_PATH,
    CHECKS,
    KINDS,
    buildRecords,
    compareToBaseline,
    emptyBaseline,
    formatBaseline,
    formatComparison,
    groupRecords,
    isClean,
    normaliseName,
    normaliseTarget,
    ownAdditions,
    readBaseline,
    recordKey,
    updateBaselineFile,
    updatedBaseline,
    validateBaseline,
} from '../../support/helpers/keyboard-baseline.js';
import { causeOf } from '../../support/helpers/keyboard-causes.js';

const observation = (overrides = {}) => ({ surface: 'menu.composer.options', owner: 'A', viewport: '1440x900', check: 'activate', kind: 'space', target: 'div#options_button', name: 'Options', ...overrides });
const record = (overrides = {}) => ({ surface: 'menu.composer.options', viewport: '1440x900', check: 'activate', kind: 'space', target: 'div#options_button', ...overrides });
const sections = (overrides = {}) => ({ A: [], B: [], C: [], ...overrides });
const units = (...surfaces) => surfaces.flatMap(surface => ['1440x900', '390x844'].map(viewport => ({ surface, viewport })));
const compare = (observed, baseline, judged = units('menu.composer.options')) => compareToBaseline({ observed, baseline, units: judged });

describe('normaliseName', () => {
    test('collapses white space and turns numbers into a star, so a counter does not move the record', () => {
        expect(normaliseName('  Message   12\n actions ')).toBe('Message * actions');
    });

    test('cuts a long name at forty characters', () => {
        const name = normaliseName('x'.repeat(100));
        expect(name).toHaveLength(40);
        expect(name.endsWith('…')).toBe(true);
    });

    test('an absent name is empty', () => {
        expect(normaliseName(undefined)).toBe('');
    });
});

describe('normaliseTarget', () => {
    it('drops a generated token inside an id and keeps words and counters as the axe baseline does', () => {
        expect(normaliseTarget('input#sb-list-search-bbsm1ua')).toBe('input#sb-list-search-*');
        expect(normaliseTarget('div#sb-list-search-x4lir-field > button')).toBe('div#sb-list-search-*-field > button');
        expect(normaliseTarget('div#sb-popup-title-12')).toBe('div#sb-popup-title-*');
        expect(normaliseTarget('button#sb-list-search-header')).toBe('button#sb-list-search-header');
    });
});

describe('buildRecords', () => {
    test('groups by owner class and sorts each class by key', () => {
        const built = buildRecords([
            observation({ surface: 'z.surface', owner: 'C' }),
            observation({ surface: 'b.surface', owner: 'A' }),
            observation({ surface: 'a.surface', owner: 'A' }),
        ]);
        expect(built.A.map(item => item.surface)).toEqual(['a.surface', 'b.surface']);
        expect(built.B).toEqual([]);
        expect(built.C.map(item => item.surface)).toEqual(['z.surface']);
    });

    test('merges controls with one description into one record with their count and their smallest name', () => {
        const built = buildRecords([
            observation({ target: 'button.reaction:nth-child(2)', name: 'Red Heart' }),
            observation({ target: 'button.reaction:nth-child(5)', name: 'Fire' }),
            observation({ target: 'button.reaction:nth-child(7)', name: 'Thumbs Up' }),
        ]);
        expect(built.A).toEqual([record({ target: 'button.reaction', name: 'Fire', count: 3 })]);
    });

    test('is the same for any order of the observations', () => {
        const list = [observation({ target: 'a#one' }), observation({ target: 'a#two' }), observation({ target: 'a#one', name: 'Aardvark' })];
        expect(buildRecords([...list].reverse())).toEqual(buildRecords(list));
    });

    test('keeps the cause that the classifier gave, and no field that has no value', () => {
        const [only] = buildRecords([observation({ cause: 'K-1', name: '' })]).A;
        expect(only).toEqual(record({ cause: 'K-1' }));
        expect(Object.keys(only)).not.toContain('count');
    });

    test('a counter in a target does not make a new record on the next boot', () => {
        const first = buildRecords([observation({ target: 'li#sb-popup-title-12' })]);
        const second = buildRecords([observation({ target: 'li#sb-popup-title-31' })]);
        expect(first).toEqual(second);
    });
});

describe('compareToBaseline', () => {
    test('a run equal to the baseline reports nothing', () => {
        const built = buildRecords([observation()]);
        expect(isClean(compare(built, built))).toBe(true);
        expect(formatComparison(compare(built, built))).toEqual([]);
    });

    test('a gap that no record covers is added, with its class', () => {
        const result = compare(buildRecords([observation({ owner: 'B' })]), sections());
        expect(result.added).toEqual([{ owner: 'B', record: record({ name: 'Options' }) }]);
        expect(formatComparison(result).join('\n')).toContain('not in keyboard-baseline.json');
    });

    test('a record whose gap is gone is fixed, and the message says how to take it out', () => {
        const result = compare(sections(), sections({ A: [record()] }));
        expect(result.fixed).toEqual([{ owner: 'A', record: record() }]);
        expect(formatComparison(result).join('\n')).toContain('no longer occur');
        expect(formatComparison(result).join('\n')).toContain('SURFACE_KEYBOARD_UPDATE=1');
    });

    test('a record of a surface or a viewport that the run did not judge is left alone', () => {
        const baseline = sections({ A: [record({ surface: 'other.surface' }), record({ viewport: '390x844' })] });
        const result = compare(sections(), baseline, [{ surface: 'menu.composer.options', viewport: '1440x900' }]);
        expect(result.fixed).toEqual([]);
    });

    test('a different cause or count is a change, which a name or a position alone is not', () => {
        const baseline = sections({ A: [record({ cause: 'K-1', name: 'Old name' })] });
        expect(compare(buildRecords([observation({ cause: 'K-1', name: 'New name' })]), baseline).changed).toEqual([]);
        const result = compare(buildRecords([observation({ cause: 'K-2' })]), baseline);
        expect(result.changed.map(item => item.record.cause)).toEqual(['K-2']);
    });

    test('a record in the section of another class than the surface now has is moved', () => {
        const result = compare(buildRecords([observation({ owner: 'B' })]), sections({ A: [record()] }));
        expect(result.moved.map(item => [item.from, item.to])).toEqual([['A', 'B']]);
    });

    test('a record of a surface that is not in the registry is reported when the registry is given', () => {
        const baseline = sections({ C: [record({ surface: 'menu.gone' })] });
        const result = compareToBaseline({ observed: sections(), baseline, units: [], known: new Set(['menu.composer.options']) });
        expect(result.fixed).toEqual([{ owner: 'C', record: record({ surface: 'menu.gone' }), gone: true }]);
    });

    test('the viewport is part of the key', () => {
        expect(recordKey(record({ viewport: '390x844' }))).not.toBe(recordKey(record()));
    });
});

describe('a registry state', () => {
    test('is part of the key, so a gap of the surface and one of its state are two records', () => {
        expect(recordKey(record({ state: 'search-open' }))).not.toBe(recordKey(record()));
        const built = buildRecords([observation(), observation({ state: 'search-open' })]);
        expect(built.A.map(item => item.state)).toEqual([undefined, 'search-open']);
    });

    test('a run of the surface leaves the records of its states alone, and the other way round', () => {
        const baseline = sections({ A: [record(), record({ state: 'search-open' })] });
        const plain = compare(sections(), baseline, [{ surface: 'menu.composer.options', viewport: '1440x900' }]);
        expect(plain.fixed.map(item => item.record.state)).toEqual([undefined]);
        const stateRun = compare(sections(), baseline, [{ surface: 'menu.composer.options', state: 'search-open', viewport: '1440x900' }]);
        expect(stateRun.fixed.map(item => item.record.state)).toEqual(['search-open']);
    });

    test('names its state in the message and is checked by the validator', () => {
        expect(formatComparison(compare(buildRecords([observation({ state: 'search-open' })]), sections())).join('\n')).toContain('menu.composer.options state search-open at 1440x900');
        expect(validateBaseline({ version: 1, A: [record({ state: '' })], B: [], C: [] }).join('\n')).toContain('state must be a non-empty string');
    });
});

describe('formatBaseline', () => {
    test('writes one record per line in key order, the same bytes for the same records', () => {
        const baseline = { version: 1, ...buildRecords([observation({ target: 'a#b' }), observation({ target: 'a#a' }), observation({ owner: 'C', surface: 'x.y' })]) };
        const text = formatBaseline(baseline);
        expect(text).toBe(formatBaseline({ ...baseline, A: [...baseline.A].reverse() }));
        expect(text.split('\n').filter(line => line.startsWith('        {'))).toHaveLength(3);
        expect(text.indexOf('a#a')).toBeLessThan(text.indexOf('a#b'));
        expect(JSON.parse(text)).toEqual(baseline);
    });

    test('an empty baseline has three empty classes', () => {
        expect(JSON.parse(formatBaseline(emptyBaseline()))).toEqual({ version: 1, A: [], B: [], C: [] });
    });
});

describe('validateBaseline', () => {
    test('accepts what it writes', () => {
        const baseline = { version: 1, ...buildRecords([observation({ cause: 'K-1' })]) };
        expect(validateBaseline(baseline)).toEqual([]);
    });

    test('refuses an unknown check or kind, a repeated key, a bad cause and a count of one', () => {
        const problems = validateBaseline({ version: 1, A: [record({ check: 'tab' }), record(), record(), record({ target: 'b#x', cause: 'later' }), record({ target: 'b#y', count: 1 })], B: [], C: [] });
        expect(problems.join('\n')).toContain('not a known check and kind');
        expect(problems.join('\n')).toContain('repeats');
        expect(problems.join('\n')).toContain('cause must look like');
        expect(problems.join('\n')).toContain('count must be');
    });

    test('refuses a file that has no version or lacks a class', () => {
        expect(validateBaseline({})).not.toEqual([]);
        expect(validateBaseline({ version: 1, A: [], B: [] })).toContain('The "C" section must be an array.');
    });

    test('every kind of every check is a known pair', () => {
        for (const check of CHECKS) {
            expect(KINDS[check].length).toBeGreaterThan(0);
        }
    });
});

describe('updatedBaseline', () => {
    test('replaces the judged units and keeps the others', () => {
        const baseline = sections({ C: [record({ surface: 'other.surface' }), record({ target: 'a#old' })] });
        const observed = buildRecords([observation({ owner: 'C', target: 'a#new' })]);
        const next = updatedBaseline(baseline, { observed, units: units('menu.composer.options') });
        expect(next.C.map(item => `${item.surface} ${item.target}`).sort()).toEqual(['menu.composer.options a#new', 'other.surface div#options_button']);
    });

    test('refuses to add to class A or B unless it is allowed, and says so', () => {
        const observed = buildRecords([observation()]);
        expect(() => updatedBaseline(sections(), { observed, units: units('menu.composer.options') })).toThrow(/class A or B/);
        const next = updatedBaseline(sections(), { observed, units: units('menu.composer.options') }, { allowOwn: true });
        expect(next.A).toHaveLength(1);
    });

    test('adds to class C without being told to', () => {
        const observed = buildRecords([observation({ owner: 'C' })]);
        expect(updatedBaseline(sections(), { observed, units: units('menu.composer.options') }).C).toHaveLength(1);
    });

    test('a fix that shrinks a class needs no permission', () => {
        const baseline = sections({ A: [record()] });
        expect(updatedBaseline(baseline, { observed: sections(), units: units('menu.composer.options') }).A).toEqual([]);
    });

    test('a control added to a record that stands for several counts as a rise', () => {
        const baseline = sections({ A: [record({ count: 2 })] });
        const observed = buildRecords([observation(), observation(), observation()]);
        expect(ownAdditions(compare(observed, baseline)).map(item => item.count)).toEqual([3]);
    });
});

describe('updateBaselineFile', () => {
    test('writes the file under a lock and reads it back', async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'keyboard-baseline-'));
        const file = path.join(directory, 'baseline.json');
        try {
            await updateBaselineFile({ observed: buildRecords([observation()]), units: units('menu.composer.options') }, { allowOwn: true, file });
            await updateBaselineFile({ observed: buildRecords([observation({ surface: 'menu.other', owner: 'C' })]), units: units('menu.other') }, { file });
            const read = readBaseline(file);
            expect(read.A.map(item => item.surface)).toEqual(['menu.composer.options']);
            expect(read.C.map(item => item.surface)).toEqual(['menu.other']);
            expect(fs.readFileSync(file, 'utf8')).toBe(formatBaseline(read));
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });

    test('a missing file reads as null', () => {
        expect(readBaseline(path.join(os.tmpdir(), 'keyboard-baseline-missing.json'))).toBeNull();
    });
});

describe('groupRecords', () => {
    test('counts records by cause, class and family, with the combination that one fix agent works on', () => {
        const baseline = {
            version: 1,
            A: [record({ cause: 'K-1' }), record({ target: 'b#x', cause: 'K-1', surface: 'dialog.window.x' }), record({ target: 'b#y' })],
            B: [record({ cause: 'K-1', surface: 'panel.side.y' })],
            C: [],
        };
        const grouped = groupRecords(baseline);
        expect(grouped.total).toBe(4);
        expect(grouped.byCause).toEqual({ 'K-1': 3, none: 1 });
        expect(grouped.byClass).toEqual({ A: 3, B: 1 });
        expect(grouped.byFamily).toEqual({ dialog: 1, menu: 2, panel: 1 });
        expect(grouped.byCauseClassFamily['K-1 A menu']).toBe(1);
    });
});

describe('the committed baseline', () => {
    test('is valid, and is the text that formatBaseline writes', () => {
        const baseline = readBaseline(BASELINE_PATH);
        if (baseline === null) {
            return;
        }
        expect(fs.readFileSync(BASELINE_PATH, 'utf8')).toBe(formatBaseline(baseline));
    });
});

describe('causeOf', () => {
    const gap = (overrides = {}) => ({ surface: 'menu.composer.options', check: 'activate', kind: 'space', target: 'div#options_button', hints: { native: false }, ...overrides });

    test('Space that a non-native control ignores is K-1, and a native one is not', () => {
        expect(causeOf(gap())).toBe('K-1');
        expect(causeOf(gap({ hints: { native: true } }))).toBe('');
        expect(causeOf(gap({ kind: 'enter' }))).toBe('');
    });

    test.each([
        [{ check: 'reach', kind: 'trap', target: 'textarea#qr--modal-message' }, 'K-4'],
        [{ check: 'reach', kind: 'too-many-stops', target: 'div#chat' }, 'K-3'],
        [{ check: 'reach', kind: 'no-initial-focus', surface: 'dialog.window.token-counter' }, 'K-5'],
        [{ check: 'reach', kind: 'no-initial-focus', surface: 'panel.side.cfg' }, ''],
        [{ check: 'reach', kind: 'no-initial-focus', surface: 'status.assistant-picker.empty', hints: { dialogRoot: true } }, 'K-5'],
        [{ check: 'reach', kind: 'no-arrow-keys' }, 'K-8'],
        [{ check: 'reach', kind: 'no-keyboard-open', hints: { native: false } }, 'K-2'],
        [{ check: 'reach', kind: 'no-keyboard-open', hints: { native: true } }, ''],
        [{ check: 'reach', kind: 'unreached', surface: 'dialog.window.quick-reply-editor', hints: { beyondTrap: true } }, 'K-4'],
        [{ check: 'reach', kind: 'unreached', surface: 'editor.quick-reply', hints: { beyondTrap: true } }, 'K-4'],
        [{ check: 'reach', kind: 'unreached', surface: 'dialog.window.token-counter', hints: { beyondTrap: true } }, ''],
        [{ check: 'ring', kind: 'two-rings' }, 'K-6'],
        [{ check: 'ring', kind: 'no-ring' }, 'K-11'],
        [{ check: 'menu', kind: 'secondary-click-acts' }, 'K-7'],
        [{ check: 'menu', kind: 'f10' }, 'K-12'],
        [{ check: 'escape', kind: 'no-close' }, 'K-9'],
        [{ check: 'escape', kind: 'focus-lost' }, 'K-9'],
        [{ check: 'drag', kind: 'no-keyboard-route', surface: 'list.sampler-order-horde' }, 'K-10'],
        [{ check: 'drag', kind: 'no-keyboard-route', surface: 'list.logit-bias' }, ''],
        [{ check: 'reach', kind: 'unreached', hints: { controlKind: 'pointer', why: 'not-focusable' } }, 'K-2'],
        [{ check: 'reach', kind: 'unreached', hints: { controlKind: 'native', why: 'focusable-but-not-reached' } }, ''],
        [{ check: 'reach', kind: 'unreached', surface: 'home.help', target: 'div.sb-list-editor__divider', hints: { controlKind: 'native' } }, 'K-13'],
    ])('%j is %j', (overrides, expected) => {
        expect(causeOf(gap({ hints: {}, ...overrides }))).toBe(expected);
    });
});
