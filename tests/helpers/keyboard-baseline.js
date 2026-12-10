/**
 * The baseline of the keyboard audit (`audit/surface-keyboard.e2e.js`): how a gap that the probe saw becomes a record, how the gaps of a run
 * are compared with the fixture `fixtures/keyboard-baseline.json`, and how the fixture is updated. Nothing here imports Playwright, so the
 * unit tests load it. It follows `axe-baseline.js`, whose file lock and atomic write it reuses.
 *
 * The fixture has one section for each owner class of the registry: `A` (SillyBunny's own surfaces), `B` (upstream surfaces that a SillyBunny
 * adapter restyles) and `C` (untouched upstream surfaces and bundled extensions). Classes A and B must shrink to nothing, so an update never
 * adds to them unless it is told to.
 *
 * A record is one gap of one control at one viewport: the surface (and its registry state, when a state was open), the viewport, the check that found it, the kind of gap, and the control's
 * stable description (a selector that drops positions and counters). `name` is the control's accessible name, kept to read the file by and not
 * compared. `cause` names the shared cause (`K-1` to `K-13` of `decisions.md`) when the classifier knows it, so that one fix removes one
 * group of records. A record that stands for several controls with the same description carries their `count`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normaliseTarget as normaliseAxeTarget, withFileLock, writeFileAtomically } from './axe-baseline.js';

export { withFileLock, writeFileAtomically };

/** A word of an id that is a generated base-36 token (`bbsm1ua` in `sb-list-search-bbsm1ua-field`): it has digits and letters, which a counter or a word does not. */
const isGeneratedToken = token => token.length >= 5 && token.length <= 9 && /^[a-z0-9]+$/.test(token) && /\d/.test(token) && /[a-z]/.test(token);

/**
 * The control's selector without what changes from boot to boot: what the axe baseline drops, and a random token inside an id.
 * @param {string | readonly unknown[]} target
 * @returns {string}
 */
export function normaliseTarget(target) {
    const stable = Array.isArray(target)
        ? target
        : String(target).replace(/#([\w-]+)/g, (match, id) => `#${id.split('-').map((token, index) => (index > 0 && isGeneratedToken(token) ? '*' : token)).join('-')}`);
    return normaliseAxeTarget(stable);
}

export const BASELINE_VERSION = 1;
export const BASELINE_PATH = fileURLToPath(new URL('../fixtures/keyboard-baseline.json', import.meta.url));
export const CLASSES = Object.freeze(['A', 'B', 'C']);
/** The classes that the phase must leave empty. */
export const OWN_CLASSES = Object.freeze(['A', 'B']);

/** The six checks of the audit, and the kinds of gap that each reports. */
export const KINDS = Object.freeze({
    reach: ['unreached', 'trap', 'too-many-stops', 'asymmetric', 'no-initial-focus', 'no-arrow-keys', 'no-keyboard-open'],
    ring: ['no-ring', 'two-rings'],
    activate: ['enter', 'space'],
    escape: ['no-close', 'focus-lost', 'focus-elsewhere'],
    menu: ['menu-key', 'shift-f10', 'f10', 'secondary-click-acts'],
    drag: ['no-keyboard-route'],
});
export const CHECKS = Object.freeze(Object.keys(KINDS));

export const UPDATE_VARIABLE = 'SURFACE_KEYBOARD_UPDATE';
export const ALLOW_VARIABLE = 'SURFACE_KEYBOARD_ALLOW_OWN';
export const FIXTURE_VARIABLE = 'SURFACE_KEYBOARD_FIXTURE';
export const UPDATE_COMMAND = `${UPDATE_VARIABLE}=1 ${ALLOW_VARIABLE}=1 e2e -c playwright.audit.config.js audit/surface-keyboard.e2e.js (run from tests/)`;
export const ALLOW_HINT = `Records may be added to classes A and B only with ${ALLOW_VARIABLE}=1 next to ${UPDATE_VARIABLE}=1.`;

const NAME_LENGTH = 40;

/**
 * An accessible name that stays the same from run to run: whitespace is collapsed, runs of digits become `*`, and it is cut at
 * `NAME_LENGTH` characters.
 * @param {string | undefined} name
 * @returns {string}
 */
export function normaliseName(name) {
    const text = String(name ?? '').replace(/\s+/g, ' ').trim().replace(/\d+/g, '*');
    return text.length > NAME_LENGTH ? `${text.slice(0, NAME_LENGTH - 1)}…` : text;
}

/**
 * @typedef {object} Observation One control with a gap, at one viewport, as the probe saw it.
 * @property {string} surface
 * @property {string} [state] The registry state that was open on top of the surface, absent for the surface as found.
 * @property {'A' | 'B' | 'C'} owner
 * @property {string} viewport
 * @property {string} check One of `CHECKS`.
 * @property {string} kind One of `KINDS[check]`.
 * @property {string} target The control's selector as the page describes it, before normalising.
 * @property {string} [name] The control's accessible name.
 * @property {string} [cause] `K-1` to `K-13`, when known.
 *
 * @typedef {object} BaselineRecord
 * @property {string} surface
 * @property {string} [state]
 * @property {string} viewport
 * @property {string} check
 * @property {string} kind
 * @property {string} target The normalised selector.
 * @property {string} [name]
 * @property {string} [cause]
 * @property {number} [count] How many controls share the description, when more than one.
 *
 * @typedef {{ A: BaselineRecord[], B: BaselineRecord[], C: BaselineRecord[] }} Sections
 * @typedef {{ surface: string, state?: string, viewport: string }} Unit A surface, or one state of it, at a viewport that the run judged.
 */

/**
 * The key of a record: what makes two records the same gap.
 * @param {Pick<BaselineRecord, 'surface' | 'viewport' | 'check' | 'kind' | 'target'>} record
 * @returns {string}
 */
export function recordKey(record) {
    return JSON.stringify([record.surface, record.state ?? '', record.viewport, record.check, record.kind, record.target]);
}

const unitKey = unit => JSON.stringify([unit.surface, unit.state ?? '', unit.viewport]);
const compareRecords = (first, second) => {
    const [a, b] = [recordKey(first), recordKey(second)];
    return a < b ? -1 : a > b ? 1 : 0;
};

/**
 * Turns the observations of a run into records, grouped by owner class. Observations of one key become one record with their count and the
 * smallest of their names, so that the order in which the probe met the controls does not show in the file.
 * @param {readonly Observation[]} observations
 * @returns {Sections}
 */
export function buildRecords(observations) {
    const groups = new Map();
    for (const observation of observations) {
        const target = normaliseTarget(observation.target);
        const key = `${observation.owner}${recordKey({ ...observation, target })}`;
        const group = groups.get(key) ?? { owner: observation.owner, record: { surface: observation.surface, ...(observation.state && { state: observation.state }), viewport: observation.viewport, check: observation.check, kind: observation.kind, target }, names: [], causes: new Set(), count: 0 };
        group.count++;
        if (observation.name) {
            group.names.push(normaliseName(observation.name));
        }
        if (observation.cause) {
            group.causes.add(observation.cause);
        }
        groups.set(key, group);
    }
    const sections = { A: [], B: [], C: [] };
    for (const { owner, record, names, causes, count } of groups.values()) {
        const [name] = names.filter(Boolean).sort();
        const [cause] = [...causes].sort();
        sections[owner].push({ ...record, ...(name && { name }), ...(cause && { cause }), ...(count > 1 && { count }) });
    }
    for (const owner of CLASSES) {
        sections[owner].sort(compareRecords);
    }
    return sections;
}

/** The fields of a record that the comparison reads besides its key. A record that differs in one of them is `changed`. */
const comparedFields = record => JSON.stringify([record.cause ?? '', record.count ?? 1]);

/**
 * Compares the gaps of a run with the fixture. Only the records of the surfaces and viewports that the run judged (`units`) are compared,
 * so a run of one family leaves the other families alone.
 *
 * `added` are gaps that no record covers; `fixed` are records whose gap no longer occurs (and records of a surface that is gone from the
 * registry, when `known` is given); `changed` are records whose cause or count differ; `moved` are records that sit in the section of
 * another owner class than the surface's now.
 * @param {{ observed: Sections, baseline: Sections, units: readonly Unit[], known?: ReadonlySet<string> }} input `known` is the set of surface ids that are in the registry.
 */
export function compareToBaseline({ observed, baseline, units, known }) {
    const judged = new Set(units.map(unitKey));
    const inScope = record => judged.has(unitKey(record));
    const seen = new Map(CLASSES.flatMap(owner => observed[owner].map(record => [recordKey(record), { owner, record }])));
    const added = [];
    const fixed = [];
    const changed = [];
    const moved = [];
    const present = new Set();
    for (const owner of CLASSES) {
        for (const record of baseline[owner]) {
            const key = recordKey(record);
            present.add(key);
            if (known && !known.has(record.surface)) {
                fixed.push({ owner, record, gone: true });
                continue;
            }
            if (!inScope(record)) {
                continue;
            }
            const now = seen.get(key);
            if (!now) {
                fixed.push({ owner, record });
            } else if (now.owner !== owner) {
                moved.push({ from: owner, to: now.owner, record: now.record });
            } else if (comparedFields(now.record) !== comparedFields(record)) {
                changed.push({ owner, record: now.record, was: record });
            }
        }
    }
    for (const [key, { owner, record }] of seen) {
        if (!present.has(key)) {
            added.push({ owner, record });
        }
    }
    const order = (a, b) => compareRecords(a.record, b.record);
    return { added: added.sort(order), fixed: fixed.sort(order), changed: changed.sort(order), moved: moved.sort(order) };
}

/** Whether a comparison has nothing to report. */
export const isClean = comparison => Object.values(comparison).every(list => list.length === 0);

/**
 * The records that an update would add to classes A and B: new ones, ones that move into them, and ones that grew.
 * @param {ReturnType<typeof compareToBaseline>} comparison
 */
export function ownAdditions(comparison) {
    return [
        ...comparison.added.filter(item => OWN_CLASSES.includes(item.owner)).map(item => item.record),
        ...comparison.moved.filter(item => OWN_CLASSES.includes(item.to)).map(item => item.record),
        ...comparison.changed.filter(item => OWN_CLASSES.includes(item.owner) && (item.record.count ?? 1) > (item.was.count ?? 1)).map(item => item.record),
    ];
}

/**
 * @param {BaselineRecord} record
 * @returns {string}
 */
export function describeRecord(record) {
    return `${record.surface}${record.state ? ` state ${record.state}` : ''} at ${record.viewport}: ${record.check}/${record.kind} ${record.target}${record.name ? ` "${record.name}"` : ''}${record.count ? ` (${record.count} controls)` : ''}${record.cause ? ` [${record.cause}]` : ''}`;
}

const MAX_LISTED = 25;

const listOf = (title, items) => (items.length
    ? [`${title} (${items.length}):`, ...items.slice(0, MAX_LISTED).map(item => `  ${item}`), ...(items.length > MAX_LISTED ? [`  and ${items.length - MAX_LISTED} more`] : [])]
    : []);

/**
 * The failure message of a comparison; empty when the run equals the fixture.
 * @param {ReturnType<typeof compareToBaseline>} comparison
 * @returns {string[]} One entry per problem group.
 */
export function formatComparison(comparison) {
    const problems = [];
    const added = comparison.added.map(item => `${describeRecord(item.record)} [class ${item.owner}]`);
    if (added.length) {
        problems.push(listOf('Keyboard gaps that are not in keyboard-baseline.json. Fix the control; an update would add them', added).join('\n'));
    }
    const fixed = comparison.fixed.map(item => `${describeRecord(item.record)} [class ${item.owner}${item.gone ? ', surface is not in the registry' : ''}]`);
    if (fixed.length) {
        problems.push(listOf('Records that no longer occur', fixed).join('\n'));
    }
    const changed = comparison.changed.map(item => `${describeRecord(item.record)} (the baseline has cause ${item.was.cause ?? 'none'}, count ${item.was.count ?? 1})`);
    if (changed.length) {
        problems.push(listOf('Records whose cause or count changed', changed).join('\n'));
    }
    const moved = comparison.moved.map(item => `${describeRecord(item.record)}: the fixture has it in class ${item.from}, the surface is class ${item.to}`);
    if (moved.length) {
        problems.push(listOf('Records in the section of another owner class', moved).join('\n'));
    }
    if (fixed.length || changed.length || moved.length) {
        problems.push(`Take the fixed records out of the baseline, so that the file only shrinks: ${UPDATE_COMMAND}`);
    }
    return problems;
}

/**
 * Whether a baseline is well formed.
 * @param {unknown} baseline
 * @returns {string[]} The problems; empty when valid.
 */
export function validateBaseline(baseline) {
    const problems = [];
    if (!baseline || typeof baseline !== 'object' || baseline.version !== BASELINE_VERSION) {
        return [`The baseline must be an object with version ${BASELINE_VERSION}.`];
    }
    const seen = new Map();
    for (const owner of CLASSES) {
        if (!Array.isArray(baseline[owner])) {
            problems.push(`The "${owner}" section must be an array.`);
            continue;
        }
        for (const [index, record] of baseline[owner].entries()) {
            const where = `${owner}[${index}]`;
            const text = value => typeof value === 'string' && value !== '';
            if (!record || typeof record !== 'object' || !['surface', 'viewport', 'check', 'kind', 'target'].every(field => text(record[field]))) {
                problems.push(`${where} needs a surface, a viewport, a check, a kind and a target.`);
                continue;
            }
            if (!CHECKS.includes(record.check) || !KINDS[record.check].includes(record.kind)) {
                problems.push(`${where}: "${record.check}/${record.kind}" is not a known check and kind.`);
            }
            if (record.state !== undefined && !text(record.state)) {
                problems.push(`${where}: state must be a non-empty string when present.`);
            }
            if (record.cause !== undefined && !/^K-\d{1,2}$/.test(record.cause)) {
                problems.push(`${where}: cause must look like K-1 when present.`);
            }
            if (record.count !== undefined && (!Number.isInteger(record.count) || record.count < 2)) {
                problems.push(`${where}: count must be an integer above 1 when present.`);
            }
            const key = recordKey(record);
            if (seen.has(key)) {
                problems.push(`${where} repeats ${seen.get(key)}.`);
            }
            seen.set(key, where);
        }
    }
    return problems;
}

export const emptyBaseline = () => ({ version: BASELINE_VERSION, A: [], B: [], C: [] });

/**
 * The text of the fixture: one record per line, in key order, so that a diff shows one change per line and two runs on one tree write the
 * same bytes.
 * @param {Sections} baseline
 * @returns {string}
 */
export function formatBaseline(baseline) {
    const section = records => (records.length
        ? `[\n${[...records].sort(compareRecords).map(record => `        ${JSON.stringify(record)}`).join(',\n')}\n    ]`
        : '[]');
    return `{\n    "version": ${BASELINE_VERSION},\n${CLASSES.map(owner => `    "${owner}": ${section(baseline[owner])}`).join(',\n')}\n}\n`;
}

/**
 * Reads the fixture; a missing file is `null`, and one that is not valid throws.
 * @param {string} [file]
 */
export function readBaseline(file = BASELINE_PATH) {
    if (!fs.existsSync(file)) {
        return null;
    }
    const baseline = JSON.parse(fs.readFileSync(file, 'utf8'));
    const problems = validateBaseline(baseline);
    if (problems.length) {
        throw new Error(`${path.basename(file)} is not valid:\n  ${problems.slice(0, 10).join('\n  ')}`);
    }
    return baseline;
}

/**
 * The fixture after a run. The records of the surfaces and viewports that the run judged are replaced by the records of the run; every
 * other record is kept. Throws when that adds to class A or B and `allowOwn` is not set.
 * @param {Sections} baseline
 * @param {{ observed: Sections, units: readonly Unit[] }} run
 * @param {{ allowOwn?: boolean }} [options]
 * @returns {Sections & { version: number }}
 */
export function updatedBaseline(baseline, { observed, units }, { allowOwn = false } = {}) {
    const additions = ownAdditions(compareToBaseline({ observed, baseline, units }));
    if (additions.length && !allowOwn) {
        throw new Error(`The update would add ${additions.length} record(s) to class A or B:\n${listOf('Added', additions.map(describeRecord)).join('\n')}\n${ALLOW_HINT} The baseline was not written; fix the control, or allow the rise when it is intended.`);
    }
    const judged = new Set(units.map(unitKey));
    const next = { version: BASELINE_VERSION };
    for (const owner of CLASSES) {
        next[owner] = [...baseline[owner].filter(record => !judged.has(unitKey(record))), ...observed[owner]];
    }
    return next;
}

/**
 * Applies the run of one surface to the fixture file, under a lock.
 * @param {Parameters<typeof updatedBaseline>[1]} run
 * @param {{ allowOwn?: boolean, file?: string }} [options]
 */
export async function updateBaselineFile(run, { allowOwn = false, file = BASELINE_PATH } = {}) {
    await withFileLock(file, () => {
        writeFileAtomically(file, formatBaseline(updatedBaseline(readBaseline(file) ?? emptyBaseline(), run, { allowOwn })));
    });
}

/**
 * Counts the records of a baseline (not the controls that a record stands for) by cause, by owner class and by family (the part of the
 * surface id before the first dot).
 * @param {Sections} baseline
 * @returns {{ total: number, byCause: Record<string, number>, byClass: Record<string, number>, byFamily: Record<string, number>, byCauseClassFamily: Record<string, number> }}
 */
export function groupRecords(baseline) {
    const out = { total: 0, byCause: {}, byClass: {}, byFamily: {}, byCauseClassFamily: {} };
    const add = (table, key, amount) => { table[key] = (table[key] ?? 0) + amount; };
    for (const owner of CLASSES) {
        for (const record of baseline[owner]) {
            const amount = 1;
            const cause = record.cause ?? 'none';
            const family = record.surface.split('.')[0];
            out.total += amount;
            add(out.byCause, cause, amount);
            add(out.byClass, owner, amount);
            add(out.byFamily, family, amount);
            add(out.byCauseClassFamily, `${cause} ${owner} ${family}`, amount);
        }
    }
    const sorted = table => Object.fromEntries(Object.entries(table).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    return { ...out, byCause: sorted(out.byCause), byClass: sorted(out.byClass), byFamily: sorted(out.byFamily), byCauseClassFamily: sorted(out.byCauseClassFamily) };
}
