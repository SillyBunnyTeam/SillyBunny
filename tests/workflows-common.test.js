import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from '@jest/globals';
import { parse } from 'yaml';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOWS_DIRECTORY = path.join(repoRoot, '.github', 'workflows');

/** Parsed workflows of a directory by file name, so a rule covers a workflow that a later change adds. */
function loadWorkflows(directory) {
    return Object.fromEntries(readdirSync(directory)
        .filter(name => /\.ya?ml$/.test(name))
        .sort()
        .map(name => [name, parse(readFileSync(path.join(directory, name), 'utf8'))]));
}

const workflows = loadWorkflows(WORKFLOWS_DIRECTORY);

const jobsOf = workflow => Object.entries(workflow.jobs ?? {});
const stepsOf = job => job.steps ?? [];
const isCheckout = step => typeof step.uses === 'string' && step.uses.startsWith('actions/checkout@');
const installsDependencies = job => stepsOf(job).some(step => /\b(npm ci|bun install)\b/.test(step.run ?? ''));
const triggersOf = workflow => Object.keys(workflow.on ?? {});

// --- The token of a job that pushes a branch or opens a PR ---------------------------------------

const APP_TOKEN = '${{ steps.app.outputs.token }}';
// A job that falls back to the workflow's own token on purpose, with the reason.
const TOKEN_FALLBACKS = {
    'sync-quick-image-gen.yml#sync-quick-image-gen': {
        token: '${{ steps.app.outputs.token || github.token }}',
        reason: 'the app is optional there: the app-config step skips the app when it is not set up',
    },
};
const PUSHES = /\bgit push\b|\bgh pr create\b/;
const OPENS_PR_BY_ACTION = /^peter-evans\/create-pull-request@/;

/**
 * Every credential that a publishing job hands to a checkout, to `gh pr create` or to a PR action, with the job's name.
 * A `git push` step has no credential of its own: it uses the one that its job's checkout left in the repository.
 */
function publishingTokens(workflowName, workflow) {
    const found = [];
    for (const [jobName, job] of jobsOf(workflow)) {
        const steps = stepsOf(job);
        const publishes = steps.some(step => PUSHES.test(step.run ?? '') || OPENS_PR_BY_ACTION.test(step.uses ?? ''))
            || steps.some(step => isCheckout(step) && step.with?.token);
        if (!publishes) {
            continue;
        }
        const key = `${workflowName}#${jobName}`;
        for (const step of steps) {
            if (isCheckout(step) || OPENS_PR_BY_ACTION.test(step.uses ?? '')) {
                found.push({ key, where: `${step.name ?? step.uses} (with.token)`, token: step.with?.token });
            } else if (/\bgh pr create\b/.test(step.run ?? '')) {
                found.push({ key, where: `${step.name} (env.GH_TOKEN)`, token: step.env?.GH_TOKEN });
            }
        }
    }
    return found;
}

/** Credentials of pushing jobs that are not the app token, or the listed fallback of that job. */
function tokenViolations(all) {
    return Object.entries(all).flatMap(([name, workflow]) => publishingTokens(name, workflow)
        .filter(({ key, token }) => token !== (TOKEN_FALLBACKS[key]?.token ?? APP_TOKEN))
        .map(({ key, where, token }) => `${key}: ${where} is ${JSON.stringify(token)}`));
}

// --- The checkout of a job that installs dependencies (`npm ci` or `bun install`) ------------------

// A scheduled, dispatched or called workflow runs in the cache scope of the default branch, which a chosen ref could poison.
// A pull request or tag workflow has a scope of its own, but a job there still takes its ref from an expression only by name below.
const PR_HEAD = '${{ github.event.pull_request.head.sha }}';
const PR_REASON = 'a pull_request run: its caches are scoped to the PR merge ref, so the head SHA cannot poison the default branch; its token is read-only and no secret reaches it; `npm ci --ignore-scripts` runs no install script';
const PR_CHECKS_JOBS = ['run-eslint', 'server-typecheck', 'run-tests', 'run-tests-windows', 'frontend-budgets', 'run-bun-checks', 'run-node-checks', 'run-e2e-smoke'];
// A checkout that takes its ref from an expression, by workflow, job and step name, with the expression and why it is safe.
const EXPRESSION_REF_EXCEPTIONS = {
    ...Object.fromEntries(PR_CHECKS_JOBS.map(job => [`pr-checks.yml#${job}#Checkout Repository`, { ref: PR_HEAD, reason: PR_REASON }])),
    'art-derive.yml#run-art-tests#Checkout Repository': { ref: PR_HEAD, reason: PR_REASON },
    'release.yml#build-assets#Checkout tag': {
        ref: '${{ github.sha }}',
        reason: 'a push of a release tag, which needs push access: github.sha is the commit of that tag, not a ref that someone chooses; the job has contents: read and no secret',
    },
};

/** The checkouts of the jobs that install dependencies, with the key that the exception list uses. */
function npmCiCheckouts(all) {
    return Object.entries(all).flatMap(([name, workflow]) => jobsOf(workflow)
        .filter(([, job]) => installsDependencies(job))
        .flatMap(([jobName, job]) => stepsOf(job).filter(isCheckout).map(step => ({ key: `${name}#${jobName}#${step.name}`, step }))));
}

const hasExpression = ref => String(ref ?? '').includes('${{');

/** Checkouts of those jobs with an expression in `ref` that no exception names, or credentials left in the checkout. */
function checkoutViolations(all) {
    const violations = [];
    for (const { key, step } of npmCiCheckouts(all)) {
        if (hasExpression(step.with?.ref) && EXPRESSION_REF_EXCEPTIONS[key]?.ref !== step.with.ref) {
            violations.push(`${key}: ref is ${JSON.stringify(step.with.ref)}`);
        }
        if (step.with?.['persist-credentials'] !== false) {
            violations.push(`${key}: persist-credentials is not false`);
        }
    }
    return violations;
}

/** Exceptions that no checkout of a job that installs dependencies uses any more. */
function unusedExceptions(all) {
    const used = new Set(npmCiCheckouts(all).filter(({ step }) => hasExpression(step.with?.ref)).map(({ key }) => key));
    return Object.keys(EXPRESSION_REF_EXCEPTIONS).filter(key => !used.has(key));
}

// --- One SHA for each action --------------------------------------------------------------------

const PINNED = /^([\w.-]+\/[\w./-]+)@([0-9a-f]{40})$/;

/** Every remote `uses:` of every workflow (jobs and steps) that is not a full-SHA pin, and every action under two SHAs. */
function pinViolations(all) {
    const references = Object.entries(all).flatMap(([name, workflow]) => jobsOf(workflow)
        .flatMap(([jobName, job]) => [job.uses, ...stepsOf(job).map(step => step.uses)]
            .filter(uses => typeof uses === 'string' && !uses.startsWith('./'))
            .map(uses => ({ at: `${name}#${jobName}`, uses }))));
    const violations = references.filter(({ uses }) => !PINNED.test(uses)).map(({ at, uses }) => `${at}: ${uses} is not pinned to a full SHA`);
    const firstUse = new Map();
    for (const { at, uses } of references) {
        const match = PINNED.exec(uses);
        if (match) {
            const bySha = firstUse.get(match[1]) ?? new Map();
            bySha.has(match[2]) || bySha.set(match[2], at);
            firstUse.set(match[1], bySha);
        }
    }
    for (const [action, bySha] of firstUse) {
        if (bySha.size > 1) {
            violations.push(`${action} has ${bySha.size} SHAs: ${[...bySha].map(([sha, at]) => `${sha.slice(0, 7)} in ${at}`).join(', ')}`);
        }
    }
    return violations;
}

// --- Jobs that run Playwright -------------------------------------------------------------------

const PLAYWRIGHT_RUNNER = 'ubuntu-24.04';

/** Jobs with a step that names Playwright and are not on the pinned runner image. */
function playwrightRunnerViolations(all) {
    return Object.entries(all).flatMap(([name, workflow]) => jobsOf(workflow)
        .filter(([, job]) => stepsOf(job).some(step => /playwright/.test(step.run ?? '')))
        .filter(([, job]) => job['runs-on'] !== PLAYWRIGHT_RUNNER)
        .map(([jobName, job]) => `${name}#${jobName}: runs-on is ${JSON.stringify(job['runs-on'])}`));
}

// --- Required jobs --------------------------------------------------------------------------------

// Branch protection requires these checks by name, and a workflow with a path filter would not report on every PR.
const REQUIRED_JOBS = {
    'pr-metadata.yml': { 'validate-pr-metadata': '✅ Validate PR Metadata' },
    'release-checks.yml': {
        'check-release-version': '✅ Check Release Version',
        'check-readme-mirror': '✅ Check README Mirror',
        'check-copy-placeholders': '✅ Check Placeholder Copy',
        'check-android-version': '✅ Check Android APK Version',
        'check-whats-new': '✅ Check What\'s New',
    },
    'pr-checks.yml': {
        'block-default-user-state': '✅ Block tracked default-user state',
        'run-eslint': '✅ Check ESLint on PR',
        'server-typecheck': '✅ Check Server Types',
        'run-tests': '✅ Run Unit Tests on PR',
        'run-tests-windows': '✅ Run Unit Tests on Windows',
        'frontend-budgets': '✅ Check Frontend Assets',
        'run-bun-checks': '✅ Check Bun Runtime',
        'run-node-checks': '✅ Check Node Runtime',
        'run-e2e-smoke': '✅ Run E2E Smoke on PR',
        'run-chromium-e2e': '✅ Run Chromium E2E on PR',
    },
};

// A job that runs on `if: always()` reports a result whatever the jobs before it did, so a pull request never waits for a check that GitHub skipped.
const ALWAYS_REPORTING = ['pr-checks.yml'];

function requiredJobViolations(all, required = REQUIRED_JOBS) {
    const violations = [];
    for (const [name, jobs] of Object.entries(required)) {
        const workflow = all[name];
        for (const [id, expected] of Object.entries(jobs)) {
            if (workflow?.jobs?.[id]?.name !== expected) {
                violations.push(`${name}#${id}: name is ${JSON.stringify(workflow?.jobs?.[id]?.name)}, not ${JSON.stringify(expected)}`);
            }
            if (ALWAYS_REPORTING.includes(name) && workflow?.jobs?.[id]?.if !== 'always()') {
                violations.push(`${name}#${id}: if is ${JSON.stringify(workflow?.jobs?.[id]?.if)}, not "always()"`);
            }
        }
        for (const [event, trigger] of Object.entries(workflow?.on ?? {})) {
            for (const filter of ['paths', 'paths-ignore']) {
                if (trigger?.[filter] !== undefined) {
                    violations.push(`${name}: on.${event} has a ${filter} filter`);
                }
            }
        }
    }
    return violations;
}

// --- Calls of a reusable workflow -----------------------------------------------------------------

/** Local workflow calls that name a file that does not exist, pass an input the callee does not declare, or leave out a required one. */
function callInputViolations(all) {
    return Object.entries(all).flatMap(([name, workflow]) => jobsOf(workflow)
        .filter(([, job]) => typeof job.uses === 'string' && job.uses.startsWith('./.github/workflows/'))
        .flatMap(([jobName, job]) => {
            const callee = all[path.basename(job.uses)];
            if (!callee) {
                return [`${name}#${jobName}: ${job.uses} does not exist`];
            }
            const declared = callee.on?.workflow_call?.inputs ?? {};
            const passed = Object.keys(job.with ?? {});
            return [
                ...passed.filter(input => !(input in declared)).map(input => `${name}#${jobName}: passes ${input}, which ${job.uses} does not declare`),
                ...Object.entries(declared)
                    .filter(([input, definition]) => definition.required && !passed.includes(input))
                    .map(([input]) => `${name}#${jobName}: leaves out ${input}, which ${job.uses} requires`),
            ];
        }));
}

/** A deep copy of the workflows, for a test to break one rule in. */
const cloneWorkflows = () => structuredClone(workflows);

describe('workflow files', () => {
    test('are read: the rules below cover every file of .github/workflows', () => {
        expect(Object.keys(workflows).length).toBeGreaterThanOrEqual(20);
        for (const [name, workflow] of Object.entries(workflows)) {
            expect([name, typeof workflow.jobs]).toEqual([name, 'object']);
        }
    });

    describe('a job that pushes a branch or opens a PR uses the bot token', () => {
        test('in every workflow, except the listed fallback', () => {
            expect(tokenViolations(workflows)).toEqual([]);
        });

        test('finds the jobs that publish', () => {
            const keys = new Set(Object.entries(workflows).flatMap(([name, workflow]) => publishingTokens(name, workflow).map(found => found.key)));
            expect([...keys].sort()).toEqual([
                'android-runtime.yml#update-lock',
                'post-release.yml#follow-up',
                'prepare-release.yml#prepare-release',
                'sync-quick-image-gen.yml#sync-quick-image-gen',
            ]);
        });

        test('keeps the one fallback to github.token only where the app is optional', () => {
            const fallbacks = publishingTokens('sync-quick-image-gen.yml', workflows['sync-quick-image-gen.yml']);
            expect(fallbacks.length).toBeGreaterThan(0);
            for (const { token } of fallbacks) {
                expect(token).toBe(TOKEN_FALLBACKS['sync-quick-image-gen.yml#sync-quick-image-gen'].token);
            }
            expect(Object.keys(TOKEN_FALLBACKS)).toEqual(['sync-quick-image-gen.yml#sync-quick-image-gen']);
        });

        test('fails on a checkout, a gh step or a PR action that uses github.token', () => {
            const broken = cloneWorkflows();
            const release = broken['post-release.yml'].jobs['follow-up'].steps;
            release.find(isCheckout).with.token = '${{ github.token }}';
            release.find(step => step.env?.GH_TOKEN).env.GH_TOKEN = '${{ secrets.GITHUB_TOKEN }}';
            broken['sync-quick-image-gen.yml'].jobs['sync-quick-image-gen'].steps
                .find(step => OPENS_PR_BY_ACTION.test(step.uses)).with.token = '${{ github.token }}';
            expect(tokenViolations(broken)).toHaveLength(3);

            const missing = cloneWorkflows();
            delete missing['prepare-release.yml'].jobs['prepare-release'].steps.find(isCheckout).with.token;
            expect(tokenViolations(missing)).toHaveLength(1);
        });
    });

    describe('a job that installs dependencies', () => {
        test('checks out no ref from an expression but the named ones, and keeps no credentials', () => {
            expect(checkoutViolations(workflows)).toEqual([]);
        });

        test('has no exception that nothing uses, and each exception has a reason', () => {
            expect(unusedExceptions(workflows)).toEqual([]);
            for (const [key, exception] of Object.entries(EXPRESSION_REF_EXCEPTIONS)) {
                expect([key, exception.reason.length > 20]).toEqual([key, true]);
            }
        });

        test('is found in the nightly, shard, smoke, pull request and release workflows', () => {
            const found = npmCiCheckouts(workflows).map(({ key }) => key.split('#').slice(0, 2).join('#'));
            expect(found).toEqual(expect.arrayContaining([
                'nightly.yml#checks',
                'nightly.yml#e2e-smoke',
                'e2e-chromium-shards.yml#shard',
                'android-smoke.yml#smoke',
                'pr-checks.yml#run-tests',
                'pr-checks.yml#run-bun-checks',
                'art-derive.yml#run-art-tests',
                'release.yml#build-assets',
            ]));
        });

        test('fails on a ref from an expression and on persisted credentials', () => {
            const broken = cloneWorkflows();
            const checkouts = broken['e2e-chromium-shards.yml'].jobs.shard.steps.filter(isCheckout);
            checkouts[1].with.ref = '${{ inputs.ref }}';
            delete checkouts[0].with['persist-credentials'];
            broken['android-smoke.yml'].jobs.smoke.steps.filter(isCheckout)[0].with = { ref: '${{ github.event.inputs.ref }}' };
            expect(checkoutViolations(broken)).toHaveLength(4);
        });

        test('is checked in a pull_request workflow: a new job, another expression and a new workflow fail', () => {
            expect(triggersOf(workflows['pr-checks.yml'])).toEqual(['pull_request']);

            const broken = cloneWorkflows();
            broken['pr-checks.yml'].jobs['run-eslint'].steps.find(isCheckout).with.ref = '${{ github.event.pull_request.base.ref }}';
            broken['pr-checks.yml'].jobs['new-job'] = structuredClone(broken['pr-checks.yml'].jobs['run-eslint']);
            broken['pr-checks.yml'].jobs['new-job'].steps.find(isCheckout).with.ref = PR_HEAD;
            broken['new-workflow.yml'] = { on: { pull_request: null }, jobs: { check: structuredClone(workflows['pr-checks.yml'].jobs['run-eslint']) } };

            expect(checkoutViolations(broken)).toEqual([
                'pr-checks.yml#run-eslint#Checkout Repository: ref is "${{ github.event.pull_request.base.ref }}"',
                'pr-checks.yml#new-job#Checkout Repository: ref is "${{ github.event.pull_request.head.sha }}"',
                'new-workflow.yml#check#Checkout Repository: ref is "${{ github.event.pull_request.head.sha }}"',
            ]);
        });

        test('finds an exception that its checkout no longer uses', () => {
            const fixed = cloneWorkflows();
            fixed['art-derive.yml'].jobs['run-art-tests'].steps.find(isCheckout).with.ref = 'refs/heads/staging';

            expect(unusedExceptions(fixed)).toEqual(['art-derive.yml#run-art-tests#Checkout Repository']);
        });
    });

    describe('every action', () => {
        test('is pinned to a full commit SHA, and to the same one in every workflow', () => {
            expect(pinViolations(workflows)).toEqual([]);
        });

        test('is read in jobs and steps of every workflow', () => {
            const actions = new Set(Object.values(workflows)
                .flatMap(workflow => jobsOf(workflow).flatMap(([, job]) => stepsOf(job).map(step => step.uses)))
                .filter(uses => uses && !uses.startsWith('./')).map(uses => uses.split('@')[0]));
            expect(actions.size).toBeGreaterThanOrEqual(10);
            expect(actions).toContain('actions/checkout');
        });

        test('fails on a second SHA, a tag and a branch', () => {
            const second = cloneWorkflows();
            const checkout = second['design-reference.yml'].jobs.check.steps.find(isCheckout);
            checkout.uses = `actions/checkout@${'0'.repeat(40)}`;
            expect(pinViolations(second)).toHaveLength(1);
            expect(pinViolations(second)[0]).toMatch(/^actions\/checkout has 2 SHAs/);

            const tag = cloneWorkflows();
            tag['design-reference.yml'].jobs.check.steps.find(isCheckout).uses = 'actions/checkout@v4';
            expect(pinViolations(tag)).toEqual(['design-reference.yml#check: actions/checkout@v4 is not pinned to a full SHA']);

            const reusable = cloneWorkflows();
            reusable['nightly.yml'].jobs.android.uses = 'acme/workflows/.github/workflows/x.yml@main';
            expect(pinViolations(reusable)).toHaveLength(1);
        });
    });

    describe('a job that runs Playwright', () => {
        test('runs on the pinned ubuntu-24.04 image', () => {
            expect(playwrightRunnerViolations(workflows)).toEqual([]);
        });

        test('is found in the nightly, shard, smoke and pull request workflows', () => {
            const found = Object.entries(workflows).flatMap(([name, workflow]) => jobsOf(workflow)
                .filter(([, job]) => stepsOf(job).some(step => /playwright/.test(step.run ?? '')))
                .map(([jobName]) => `${name}#${jobName}`));
            expect(found).toEqual(expect.arrayContaining([
                'nightly.yml#e2e-smoke',
                'nightly.yml#e2e-browsers',
                'nightly.yml#e2e-foundation',
                'e2e-chromium-shards.yml#shard',
                'android-smoke.yml#smoke',
                'pr-checks.yml#run-e2e-smoke',
            ]));
        });

        test('fails on ubuntu-latest', () => {
            const broken = cloneWorkflows();
            broken['e2e-chromium-shards.yml'].jobs.shard['runs-on'] = 'ubuntu-latest';
            broken['nightly.yml'].jobs['e2e-foundation']['runs-on'] = 'ubuntu-22.04';
            expect(playwrightRunnerViolations(broken)).toEqual([
                'e2e-chromium-shards.yml#shard: runs-on is "ubuntu-latest"',
                'nightly.yml#e2e-foundation: runs-on is "ubuntu-22.04"',
            ]);
        });
    });

    describe('a required check', () => {
        test('keeps the name that branch protection uses, in a workflow with no path filter', () => {
            expect(requiredJobViolations(workflows)).toEqual([]);
        });

        test('fails on a renamed job, a missing job and a path filter', () => {
            const broken = cloneWorkflows();
            broken['pr-metadata.yml'].jobs['validate-pr-metadata'].name = 'Validate PR Metadata';
            delete broken['release-checks.yml'].jobs['check-release-version'];
            broken['release-checks.yml'].on.pull_request['paths-ignore'] = ['**/*.md'];
            expect(requiredJobViolations(broken)).toHaveLength(3);
        });

        test('covers every job of the pull request checks, which report whatever the jobs before them did', () => {
            expect(Object.keys(REQUIRED_JOBS['pr-checks.yml']).sort()).toEqual(Object.keys(workflows['pr-checks.yml'].jobs).filter(id => workflows['pr-checks.yml'].jobs[id].name?.startsWith('✅ ') && workflows['pr-checks.yml'].jobs[id].if === 'always()').sort());
        });

        test('fails on a pull request job that a condition can skip, and on a renamed Chromium E2E check', () => {
            const broken = cloneWorkflows();
            broken['pr-checks.yml'].jobs['run-chromium-e2e'].if = 'success()';
            broken['pr-checks.yml'].jobs['run-e2e-smoke'].name = '✅ Run E2E Smoke';
            expect(requiredJobViolations(broken)).toEqual([
                'pr-checks.yml#run-e2e-smoke: name is "✅ Run E2E Smoke", not "✅ Run E2E Smoke on PR"',
                'pr-checks.yml#run-chromium-e2e: if is "success()", not "always()"',
            ]);
        });
    });

    describe('a call of a reusable workflow', () => {
        test('names a file that exists and passes the inputs that the file declares', () => {
            expect(callInputViolations(workflows)).toEqual([]);
        });

        test('is found in the nightly, pull request and release workflows', () => {
            const found = Object.entries(workflows).flatMap(([name, workflow]) => jobsOf(workflow)
                .filter(([, job]) => job.uses?.startsWith('./'))
                .map(([jobName]) => `${name}#${jobName}`));
            expect(found).toEqual(expect.arrayContaining([
                'nightly.yml#e2e-chromium',
                'nightly.yml#android',
                'nightly.yml#android-unit',
                'pr-checks.yml#e2e-chromium',
                'release-e2e.yml#e2e-shards',
            ]));
        });

        test('fails on an input that the callee does not declare, a missing required input and a missing file', () => {
            const broken = cloneWorkflows();
            broken['nightly.yml'].jobs['e2e-chromium'].with['fail-on-flakey'] = true;
            delete broken['pr-checks.yml'].jobs['e2e-chromium'].with['artifact-prefix'];
            broken['release-e2e.yml'].jobs['e2e-shards'].uses = './.github/workflows/e2e-chromium-shard.yml';
            expect(callInputViolations(broken)).toEqual([
                'nightly.yml#e2e-chromium: passes fail-on-flakey, which ./.github/workflows/e2e-chromium-shards.yml does not declare',
                'pr-checks.yml#e2e-chromium: leaves out artifact-prefix, which ./.github/workflows/e2e-chromium-shards.yml requires',
                'release-e2e.yml#e2e-shards: ./.github/workflows/e2e-chromium-shard.yml does not exist',
            ]);
        });
    });
});
