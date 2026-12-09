#!/usr/bin/env node

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isEntryPoint } from './ratchet-common.js';

export { isEntryPoint };

// The step-output list is capped so one very flaky shard cannot exceed the size limit of a job output.
const OUTPUT_LIST_LIMIT = 20;

/**
 * Reads a Playwright JSON report. A shard that is killed or fails during setup writes no report, and that must
 * not hide the result of the test step, so the problem is returned instead of thrown.
 * @param {string | undefined} filePath Path of the JSON report
 * @returns {{ report: object | null, problem: string | null }}
 */
export function parseReport(filePath) {
    if (!filePath) {
        return { report: null, problem: 'No report path was given and PLAYWRIGHT_JSON_OUTPUT_FILE is not set.' };
    }
    let content;
    try {
        content = fs.readFileSync(filePath, 'utf8');
    } catch (error) {
        if (error.code === 'ENOENT') {
            return { report: null, problem: `The Playwright JSON report ${filePath} was not written.` };
        }
        throw error;
    }
    if (!content.trim()) {
        return { report: null, problem: `The Playwright JSON report ${filePath} is empty.` };
    }
    try {
        return { report: JSON.parse(content), problem: null };
    } catch {
        return { report: null, problem: `The Playwright JSON report ${filePath} is not valid JSON.` };
    }
}

/**
 * Sorts the tests of a report into the ones that passed only on a retry and the ones that failed.
 * @param {object} report Parsed Playwright JSON report
 * @returns {{ flaky: { name: string }[], failed: { name: string }[], errors: string[] }}
 */
export function collectOutcomes(report) {
    const flaky = [];
    const failed = [];
    const visit = (suite, titles) => {
        for (const spec of suite.specs ?? []) {
            for (const test of spec.tests ?? []) {
                if (test.status !== 'flaky' && test.status !== 'unexpected') {
                    continue;
                }
                const location = `${spec.file}:${spec.line}`;
                const project = test.projectName ? ` [${test.projectName}]` : '';
                const name = [location, ...titles, spec.title].join(' › ') + project;
                (test.status === 'flaky' ? flaky : failed).push({ name });
            }
        }
        for (const child of suite.suites ?? []) {
            // A describe without a title, such as the one that tags a whole file, adds no segment to a name.
            visit(child, child.title ? [...titles, child.title] : titles);
        }
    };
    // The title of a top-level suite is the spec file, which the location of each test already names.
    for (const fileSuite of report?.suites ?? []) {
        visit(fileSuite, []);
    }
    // Only the first line, because a stack trace in a bullet would swamp the summary.
    const errors = (report?.errors ?? []).map(error => (error.message ?? String(error)).split('\n')[0]);
    return { flaky, failed, errors };
}

function formatGroup(heading, items, note = '') {
    return items.length ? [`${heading} (${items.length})${note}`, '', ...items.map(item => `- \`${item}\``), ''] : [];
}

/**
 * @param {{ flaky: { name: string }[], failed: { name: string }[], errors: string[] }} outcomes
 * @param {string} label Heading of the section, such as the shard name
 * @returns {string}
 */
export function formatMarkdown(outcomes, label) {
    return [
        `### ${label}`,
        '',
        ...formatGroup('Flaky', outcomes.flaky.map(entry => entry.name), ', passed only on retry'),
        ...formatGroup('Failed', outcomes.failed.map(entry => entry.name)),
        ...formatGroup('Errors outside tests', outcomes.errors),
    ].join('\n');
}

function parseArguments(argv) {
    const options = { reportPath: process.env.PLAYWRIGHT_JSON_OUTPUT_FILE, label: 'Playwright', listOut: undefined };
    for (let index = 0; index < argv.length; index++) {
        const arg = argv[index];
        if (arg === '--label' && argv[index + 1] !== undefined) {
            options.label = argv[++index];
        } else if (arg === '--list-out' && argv[index + 1] !== undefined) {
            options.listOut = argv[++index];
        } else if (!arg.startsWith('--')) {
            options.reportPath = arg;
        } else {
            throw new Error(`Unknown argument "${arg}". Usage: report-playwright-flaky.js [report.json] [--label <text>] [--list-out <file>].`);
        }
    }
    return options;
}

function appendOutputs(filePath, { flaky, failed }) {
    // A random delimiter keeps a test title from ending the multi-line value early.
    const delimiter = `EOF_${crypto.randomBytes(8).toString('hex')}`;
    const shown = flaky.slice(0, OUTPUT_LIST_LIMIT).map(entry => entry.name);
    if (flaky.length > shown.length) {
        shown.push(`... and ${flaky.length - shown.length} more`);
    }
    const lines = [`flaky_count=${flaky.length}`, `failed_count=${failed.length}`, `flaky_list<<${delimiter}`, ...shown, delimiter, ''];
    fs.appendFileSync(filePath, lines.join('\n'), 'utf8');
}

function runCli() {
    const options = parseArguments(process.argv.slice(2));
    const { report, problem } = parseReport(options.reportPath);
    const outcomes = collectOutcomes(report);

    const markdown = problem
        ? `### ${options.label}\n\n${problem}\n`
        : formatMarkdown(outcomes, options.label);
    const hasFindings = Boolean(problem) || outcomes.flaky.length > 0 || outcomes.failed.length > 0 || outcomes.errors.length > 0;

    if (options.listOut) {
        fs.mkdirSync(path.dirname(path.resolve(options.listOut)), { recursive: true });
        fs.writeFileSync(options.listOut, outcomes.flaky.map(entry => `${entry.name}\n`).join(''), 'utf8');
    }
    if (process.env.GITHUB_OUTPUT) {
        appendOutputs(process.env.GITHUB_OUTPUT, outcomes);
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
        if (hasFindings) {
            fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`, 'utf8');
        }
        console.log(problem ?? `${options.label}: ${outcomes.flaky.length} flaky, ${outcomes.failed.length} failed.`);
    } else if (hasFindings) {
        console.log(markdown);
    } else {
        console.log(`${options.label}: no flaky or failed tests.`);
    }
}

if (isEntryPoint(process.argv[1], import.meta.url)) {
    try {
        runCli();
    } catch (error) {
        // This script only reports, so a failure to report must not fail the job that ran the tests.
        console.error(error.message);
    }
}
