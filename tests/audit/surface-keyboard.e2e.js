import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { auditSurface, initScript, trackPending } from '../support/helpers/keyboard-audit.js';
import {
    ALLOW_VARIABLE, BASELINE_PATH, FIXTURE_VARIABLE, UPDATE_COMMAND, UPDATE_VARIABLE, buildRecords, compareToBaseline, emptyBaseline, formatBaseline, formatComparison, readBaseline,
    updateBaselineFile, withFileLock, writeFileAtomically,
} from '../support/helpers/keyboard-baseline.js';
import { variantContextOptions, viewportsFor } from '../support/helpers/surface-matrix.js';
import { INTENDED } from '../support/helpers/surfaces/intended-gaps.js';
import { SURFACES, loadProblemsFor, selectSurfaces, validateSurfaces } from '../support/helpers/surfaces/index.js';

/* eslint-disable playwright/no-conditional-in-test, playwright/no-conditional-expect, playwright/expect-expect -- A surface lists its own viewports, the checks that run are chosen by the environment, and the comparison is soft. */

// The keyboard audit. It opens every surface of the registry at 1440x900 and at 390x844 (where the surface exists at them) and runs the six checks
// of `helpers/keyboard-audit.js` on it: reach (Tab, Shift+Tab, the roving rule), ring (one focus ring on each stop), activate (Return and Space),
// escape (Esc closes, the focus returns to the opener), menu (the Menu key and Shift+F10 open what the secondary click opens) and drag (a keyboard
// route for each drag). The gaps are compared with tests/support/fixtures/keyboard-baseline.json, which has a section for each owner class of the registry:
// a gap that is in no section fails the run, and so does a record that no longer occurs, so the file equals the tree. Classes A and B must end
// empty; class C (untouched upstream and bundled extensions) is the list of what stays open.
//
// SURFACE_FAMILY=<family>[,<family>] and SURFACE_ID=<id>[,<id>] limit the run to those families and surfaces; a record is judged only when its
//   surface ran at its viewport in this run.
// SURFACE_KEYBOARD_VIEWPORT=<1440x900|390x844> limits the run to one viewport.
// SURFACE_KEYBOARD_UPDATE=1 writes the fixture instead of comparing; it refuses to add a record to class A or B unless SURFACE_KEYBOARD_ALLOW_OWN=1
//   is set too.
// SURFACE_KEYBOARD_FIXTURE=<path> reads and writes that file instead of the committed fixture.
// SURFACE_KEYBOARD_DIR=<directory> sets where each surface's raw result goes (default: <tmp>/surface-keyboard/<surface>@<viewport>.json): the gaps,
//   the checks that could run, and what could not be judged and why.
//
// Every wait is for a state and no step is repeated, so two runs on one tree write the same records: see `helpers/keyboard-audit.js`.
const VIEWPORTS = Object.freeze(['1440x900', '390x844']);
const UPDATE = process.env[UPDATE_VARIABLE] === '1';
const ALLOW_OWN = process.env[ALLOW_VARIABLE] === '1';
const FIXTURE = process.env[FIXTURE_VARIABLE] ? path.resolve(process.env[FIXTURE_VARIABLE]) : BASELINE_PATH;
const OUTPUT = path.resolve(process.env.SURFACE_KEYBOARD_DIR || path.join(os.tmpdir(), 'surface-keyboard'));
const ONLY_VIEWPORT = process.env.SURFACE_KEYBOARD_VIEWPORT;
/** The budget of one surface at one viewport: a boot, six checks, and the reopens between them. A page with 12,000 elements takes over a second for each Tab press. */
const CELL_TIMEOUT_MS = 600_000;

const selection = selectSurfaces();
const viewportsOf = surface => viewportsFor(surface).filter(viewport => VIEWPORTS.includes(viewport) && (!ONLY_VIEWPORT || viewport === ONLY_VIEWPORT));
/** The units of a surface: the surface as found, and each state that the registry opens on top of it, with the viewports that each exists at. */
const unitsOf = surface => [
    { surface, state: undefined, viewports: viewportsOf(surface) },
    ...(surface.states ?? []).map(state => ({ surface, state, viewports: viewportsOf(surface).filter(viewport => !state.viewports || state.viewports.includes(viewport)) })),
].filter(unit => unit.viewports.length > 0);
const runnable = selection.surfaces.filter(surface => validateSurfaces([surface]).length === 0).flatMap(unitsOf);

test('the registry is valid', () => {
    const problems = selection.active ? loadProblemsFor(selection.families) : validateSurfaces();
    expect(problems, 'registry problems (a surface with a problem is not run)').toEqual([]);
});

if (selection.problem) {
    test('the surface filter selects surfaces', () => {
        expect(selection.problem, 'the surface filter').toBeNull();
    });
}

if (!selection.active) {
    // A full run also judges the records of surfaces that are no longer in the registry.
    test('the baseline names no surface that is gone', async () => {
        const known = new Set(SURFACES.map(surface => surface.id));
        const baseline = readBaseline(FIXTURE);
        if (baseline === null) {
            return;
        }
        // A state that the registry no longer has is gone as well.
        const states = new Set(SURFACES.flatMap(surface => (surface.states ?? []).map(state => `${surface.id} ${state.id}`)));
        const isGone = record => !known.has(record.surface) || Boolean(record.state && !states.has(`${record.surface} ${record.state}`));
        const gone = ['A', 'B', 'C'].flatMap(owner => baseline[owner]).filter(isGone);
        if (UPDATE) {
            await withFileLock(FIXTURE, () => {
                const current = readBaseline(FIXTURE);
                writeFileAtomically(FIXTURE, formatBaseline({ version: current.version, ...Object.fromEntries(['A', 'B', 'C'].map(owner => [owner, current[owner].filter(record => !isGone(record))])) }));
            });
            return;
        }
        expect(gone.map(record => `${record.surface}${record.state ? ` state ${record.state}` : ''}: ${record.check}/${record.kind}`), `records of surfaces that are not in the registry. Lock it in with: ${UPDATE_COMMAND}`).toEqual([]);
    });
}

/**
 * Fails with the step that a cell is in when it has not finished within `limit` ms, so that a stall names its surface and step and the test
 * does not wait for Playwright's own timeout. The audit itself cannot be cancelled; it ends when the context is closed.
 */
async function stalledAfter(limit, label, progress, work) {
    let timer;
    work.catch(() => {});
    try {
        return await Promise.race([work, new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`${label} stalled for ${limit / 1000}s at: ${progress.step}`)), limit);
        })]);
    } finally {
        clearTimeout(timer);
    }
}

/** Judges the gaps of one unit at the viewports that ran against the baseline, or writes them. */
async function judge(surface, state, results) {
    const units = results.map(({ viewport }) => ({ surface: surface.id, state: state?.id, viewport }));
    const observed = buildRecords(results.flatMap(result => result.observations));
    if (UPDATE) {
        await updateBaselineFile({ observed, units }, { allowOwn: ALLOW_OWN, file: FIXTURE });
        return;
    }
    const baseline = readBaseline(FIXTURE);
    expect.soft(baseline, `${path.basename(FIXTURE)} is missing. Write it with ${ALLOW_VARIABLE}=1 and: ${UPDATE_COMMAND}`).not.toBeNull();
    const problems = formatComparison(compareToBaseline({ observed, baseline: baseline ?? emptyBaseline(), units }));
    expect.soft(problems, `keyboard: ${surface.id}${state ? ` state ${state.id}` : ''} against ${path.basename(FIXTURE)}`).toEqual([]);
}

for (const { surface, state, viewports } of runnable) {
    test(`${surface.id}${state ? ` state ${state.id}` : ''}`, async ({ browser, baseURL, extraHTTPHeaders, locale, timezoneId }) => {
        test.setTimeout(viewports.length * CELL_TIMEOUT_MS);
        const results = [];
        for (const viewport of viewports) {
            const storageState = test.info().project.use.storageState;
            const context = await browser.newContext({ ...variantContextOptions({ viewport }), baseURL, locale, timezoneId, ...(extraHTTPHeaders && { extraHTTPHeaders }), ...(storageState ? { storageState } : {}) });
            try {
                const page = await context.newPage();
                // A page that asks to confirm leaving (a reload with unsaved edits) is not an answer that the probe wants.
                page.on('dialog', dialog => (dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss()).catch(() => {}));
                await page.addInitScript(initScript);
                const pending = trackPending(page, baseURL);
                const progress = { step: 'start' };
                const result = await stalledAfter(CELL_TIMEOUT_MS, `${surface.id}${state ? ` state ${state.id}` : ''} at ${viewport}`, progress, auditSurface({ page, baseURL, surface, viewport, pending, stateId: state?.id, progress }));
                results.push({ viewport, ...result });
                fs.mkdirSync(OUTPUT, { recursive: true });
                fs.writeFileSync(path.join(OUTPUT, `${surface.id}${state ? `~${state.id}` : ''}@${viewport}.json`), `${JSON.stringify({ surface: surface.id, ...(state && { state: state.id }), owner: surface.owner, viewport, judged: result.judged, opener: result.opener, ...(result.fault && { fault: result.fault }), notes: result.notes, gaps: result.observations }, null, 2)}\n`);
                // A fault of the registry is not a gap: it fails the unit with its message, and nothing is judged.
                expect.soft(result.fault, 'the registry names an opener for the overlay').toBeUndefined();
                // An intended gap that no longer occurs is a decision that the code has outgrown: the entry goes.
                for (const entry of INTENDED[`${surface.id}${state ? `~${state.id}` : ''}`] ?? []) {
                    expect.soft(result.intended.some(hit => hit.check === entry.check && hit.kind === entry.kind), `${surface.id}${state ? ` state ${state.id}` : ''} at ${viewport}: the intended gap ${entry.check}/${entry.kind} no longer occurs. Remove it from helpers/surfaces/intended-gaps.js`).toBe(true);
                }
                for (const note of result.notes) {
                    test.info().annotations.push({ type: 'not-judged', description: note });
                }
            } finally {
                await context.close().catch(() => {});
            }
        }
        await judge(surface, state, results);
    });
}
