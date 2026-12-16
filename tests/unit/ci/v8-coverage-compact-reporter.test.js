import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloneScriptCov, mergeProcessCovs } from '@bcoe/v8-coverage';
import { describe, expect, test } from '@jest/globals';

import V8CoverageCompactReporter, { compactV8CoverageEntries } from '../../support/util/v8-coverage-compact-reporter.js';
import v8CoverageCompactTestRunner, { installWorkerV8CoverageCompaction } from '../../support/util/v8-coverage-compact-test-runner.js';

const testsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function makeScriptCov(url, scriptId, ranges) {
    return {
        scriptId: String(scriptId),
        url,
        functions: [
            {
                functionName: '',
                ranges,
                isBlockCoverage: true,
            },
        ],
    };
}

function makeFunctionsScriptCov(scriptId, url, functions) {
    return { scriptId, url, functions };
}

function runIncremental(batches) {
    const reporter = new V8CoverageCompactReporter();
    const collected = [];

    for (const batch of batches) {
        const testResult = {
            v8Coverage: batch.map(entry => ({
                codeTransformResult: entry.codeTransformResult,
                result: entry.result ? cloneScriptCov(entry.result) : entry.result,
            })),
        };
        reporter.onTestFileResult({}, testResult);
        collected.push(testResult.v8Coverage);
    }

    reporter.onRunComplete();

    const processCovs = collected
        .filter(entries => entries.length > 0)
        .map(entries => ({
            result: entries.map(entry => entry.result),
        }));
    return {
        collected,
        merged: mergeProcessCovs(processCovs),
    };
}

function runBatch(batches) {
    const processCovs = batches.map(batch => ({
        result: batch.filter(entry => entry.result).map(entry => cloneScriptCov(entry.result)),
    }));
    return mergeProcessCovs(processCovs);
}

describe('V8CoverageCompactReporter', () => {
    test('merges repeated URLs incrementally in-place and matches batch mergeProcessCovs output', () => {
        const scriptA = 'file:///repo/public/script.js';
        const scriptB = 'file:///repo/public/scripts/sillybunny-tabs.js';

        const suite1Raw = [
            { codeTransformResult: { code: 'a' }, result: makeScriptCov(scriptA, 1, [{ startOffset: 0, endOffset: 100, count: 1 }, { startOffset: 10, endOffset: 40, count: 0 }]) },
            { codeTransformResult: { code: 'a' }, result: makeScriptCov(scriptA, 2, [{ startOffset: 0, endOffset: 100, count: 1 }, { startOffset: 10, endOffset: 40, count: 2 }, { startOffset: 50, endOffset: 80, count: 0 }]) },
        ];
        const suite2Raw = [
            { codeTransformResult: { code: 'a' }, result: makeScriptCov(scriptA, 3, [{ startOffset: 0, endOffset: 100, count: 1 }, { startOffset: 50, endOffset: 80, count: 3 }]) },
            { codeTransformResult: { code: 'b' }, result: makeScriptCov(scriptB, 4, [{ startOffset: 0, endOffset: 50, count: 1 }]) },
        ];
        const suite3Raw = [
            { codeTransformResult: { code: 'b' }, result: makeScriptCov(scriptB, 5, [{ startOffset: 0, endOffset: 50, count: 4 }]) },
        ];

        const expectedMerged = mergeProcessCovs([
            { result: suite1Raw.map(e => e.result) },
            { result: suite2Raw.map(e => e.result) },
            { result: suite3Raw.map(e => e.result) },
        ]);

        const reporter = new V8CoverageCompactReporter();
        const simulatedCoverageReporterStore = [];

        for (const raw of [suite1Raw, suite2Raw, suite3Raw]) {
            const testResult = { v8Coverage: raw.map(e => ({ ...e })) };
            reporter.onTestFileResult(null, testResult);
            simulatedCoverageReporterStore.push(testResult.v8Coverage);
        }

        expect(simulatedCoverageReporterStore[0]).toHaveLength(1);
        expect(simulatedCoverageReporterStore[1]).toHaveLength(1);
        expect(simulatedCoverageReporterStore[2]).toHaveLength(0);

        const actualMerged = mergeProcessCovs(
            simulatedCoverageReporterStore.map(cov => ({ result: cov.map(r => r.result) })),
        );

        expect(actualMerged).toEqual(expectedMerged);
        reporter.onRunComplete();
    });

    test('is a no-op when testResult has no v8Coverage', () => {
        const reporter = new V8CoverageCompactReporter();
        const result = {};
        reporter.onTestFileResult(null, result);
        expect(result).toEqual({});
    });

    test('3-snapshot incremental compaction [nonBlockA, nonBlockB, blockC] matches batch mergeProcessCovs', () => {
        const url = 'file:///repo/public/scripts/sample.js';
        const nonBlockA = makeFunctionsScriptCov('1', url, [
            {
                functionName: 'branchy',
                isBlockCoverage: false,
                ranges: [{ startOffset: 0, endOffset: 100, count: 1 }],
            },
        ]);
        const nonBlockB = makeFunctionsScriptCov('2', url, [
            {
                functionName: 'branchy',
                isBlockCoverage: false,
                ranges: [{ startOffset: 0, endOffset: 100, count: 2 }],
            },
        ]);
        const blockC = makeFunctionsScriptCov('3', url, [
            {
                functionName: 'branchy',
                isBlockCoverage: true,
                ranges: [
                    { startOffset: 0, endOffset: 100, count: 1 },
                    { startOffset: 50, endOffset: 100, count: 0 },
                ],
            },
        ]);

        const separateFiles = [[{ result: nonBlockA }], [{ result: nonBlockB }], [{ result: blockC }]];
        const expected = runBatch(separateFiles);
        const incremental = runIncremental(separateFiles);

        expect(incremental.merged).toEqual(expected);
        expect(incremental.merged.result[0].functions[0]).toEqual({
            functionName: 'branchy',
            isBlockCoverage: true,
            ranges: [
                { startOffset: 0, endOffset: 100, count: 1 },
                { startOffset: 50, endOffset: 100, count: 0 },
            ],
        });
        expect(incremental.collected[0]).toHaveLength(1);
        expect(incremental.collected[1]).toHaveLength(0);
        expect(incremental.collected[2]).toHaveLength(0);

        const combinedFirstBatch = [[{ result: nonBlockA }, { result: nonBlockB }], [{ result: blockC }]];
        expect(runIncremental(combinedFirstBatch).merged).toEqual(runBatch(combinedFirstBatch));
    });

    test('normalizes unsorted ranges in incoming FunctionCov snapshots before keying and merging', () => {
        const url = 'file:///repo/src/unsorted.js';
        const sortedSnap = makeFunctionsScriptCov('1', url, [
            {
                functionName: 'unsortedFn',
                isBlockCoverage: true,
                ranges: [
                    { startOffset: 0, endOffset: 100, count: 1 },
                    { startOffset: 50, endOffset: 100, count: 0 },
                ],
            },
        ]);
        const unsortedSnap = makeFunctionsScriptCov('2', url, [
            {
                functionName: 'unsortedFn',
                isBlockCoverage: true,
                ranges: [
                    { startOffset: 50, endOffset: 100, count: 3 },
                    { startOffset: 0, endOffset: 100, count: 1 },
                ],
            },
        ]);
        const expectedFunctions = [
            {
                functionName: 'unsortedFn',
                isBlockCoverage: true,
                ranges: [
                    { startOffset: 0, endOffset: 100, count: 2 },
                    { startOffset: 50, endOffset: 100, count: 3 },
                ],
            },
        ];

        const sortedFirst = runIncremental([[{ result: sortedSnap }], [{ result: unsortedSnap }]]);
        expect(sortedFirst.merged.result[0].functions).toEqual(expectedFunctions);

        const unsortedFirst = runIncremental([[{ result: unsortedSnap }], [{ result: sortedSnap }]]);
        expect(unsortedFirst.merged.result[0].functions).toEqual(expectedFunctions);
    });

    test('matches batch mergeProcessCovs when only non-block snapshots arrive or block snapshots arrive first', () => {
        const url = 'file:///repo/src/util.js';
        const nonBlockA = makeFunctionsScriptCov('1', url, [
            {
                functionName: 'helper',
                isBlockCoverage: false,
                ranges: [{ startOffset: 0, endOffset: 80, count: 1 }],
            },
        ]);
        const nonBlockB = makeFunctionsScriptCov('2', url, [
            {
                functionName: 'helper',
                isBlockCoverage: false,
                ranges: [{ startOffset: 0, endOffset: 80, count: 4 }],
            },
        ]);

        const onlyNonBlock = [[{ result: nonBlockA }], [{ result: nonBlockB }]];
        expect(runIncremental(onlyNonBlock).merged).toEqual(runBatch(onlyNonBlock));

        const blockA = makeFunctionsScriptCov('3', url, [
            {
                functionName: 'helper',
                isBlockCoverage: true,
                ranges: [
                    { startOffset: 0, endOffset: 80, count: 1 },
                    { startOffset: 40, endOffset: 80, count: 0 },
                ],
            },
        ]);
        const blockC = makeFunctionsScriptCov('4', url, [
            {
                functionName: 'helper',
                isBlockCoverage: true,
                ranges: [
                    { startOffset: 0, endOffset: 80, count: 1 },
                    { startOffset: 0, endOffset: 40, count: 0 },
                ],
            },
        ]);

        const blockThenNonBlockThenBlock = [[{ result: blockA }], [{ result: nonBlockB }], [{ result: blockC }]];
        expect(runIncremental(blockThenNonBlockThenBlock).merged).toEqual(runBatch(blockThenNonBlockThenBlock));
    });

    test('matches batch mergeProcessCovs when two zero-count block snapshots precede a non-block snapshot', () => {
        const url = 'file:///repo/src/zero.js';
        const blockZeroA = makeFunctionsScriptCov('1', url, [
            {
                functionName: 'uncalled',
                isBlockCoverage: true,
                ranges: [{ startOffset: 0, endOffset: 50, count: 0 }],
            },
        ]);
        const blockZeroB = makeFunctionsScriptCov('2', url, [
            {
                functionName: 'uncalled',
                isBlockCoverage: true,
                ranges: [{ startOffset: 0, endOffset: 50, count: 0 }],
            },
        ]);
        const nonBlockC = makeFunctionsScriptCov('3', url, [
            {
                functionName: 'uncalled',
                isBlockCoverage: false,
                ranges: [{ startOffset: 0, endOffset: 50, count: 3 }],
            },
        ]);

        const sequence = [[{ result: blockZeroA }], [{ result: blockZeroB }], [{ result: nonBlockC }]];
        expect(runIncremental(sequence).merged).toEqual(runBatch(sequence));
    });

    test('preserves passthrough entries without URLs and retains first non-empty codeTransformResult', () => {
        const reporter = new V8CoverageCompactReporter();
        const url = 'file:///repo/src/transform.js';
        const passthroughEntry = { codeTransformResult: { wrapperLength: 0 }, result: {} };
        const firstResult = {
            v8Coverage: [
                passthroughEntry,
                {
                    codeTransformResult: undefined,
                    result: makeFunctionsScriptCov('1', url, [
                        { functionName: 'a', isBlockCoverage: true, ranges: [{ startOffset: 0, endOffset: 20, count: 1 }] },
                    ]),
                },
            ],
        };
        const transform = { code: 'export const x = 1;', wrapperLength: 0 };
        const secondResult = {
            v8Coverage: [
                {
                    codeTransformResult: transform,
                    result: makeFunctionsScriptCov('2', url, [
                        { functionName: 'a', isBlockCoverage: true, ranges: [{ startOffset: 0, endOffset: 20, count: 2 }] },
                    ]),
                },
            ],
        };

        reporter.onTestFileResult({}, firstResult);
        reporter.onTestFileResult({}, secondResult);

        expect(firstResult.v8Coverage).toHaveLength(2);
        expect(firstResult.v8Coverage[0]).toBe(passthroughEntry);
        expect(firstResult.v8Coverage[1].codeTransformResult).toBe(transform);
        expect(firstResult.v8Coverage[1].result.functions[0].ranges[0].count).toBe(3);
        expect(secondResult.v8Coverage).toEqual([]);
        reporter.onRunComplete();
    });

    test('declares @bcoe/v8-coverage and jest-circus directly in tests/package.json matching tests/package-lock.json', () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(testsDir, 'package.json'), 'utf8'));
        const lock = JSON.parse(fs.readFileSync(path.join(testsDir, 'package-lock.json'), 'utf8'));
        const v8Version = lock.packages['node_modules/@bcoe/v8-coverage']?.version;
        const circusVersion = lock.packages['node_modules/jest-circus']?.version;

        expect(v8Version).toBe('0.2.3');
        expect(pkg.devDependencies['@bcoe/v8-coverage']).toBe(`^${v8Version}`);
        expect(lock.packages[''].devDependencies['@bcoe/v8-coverage']).toBe(`^${v8Version}`);

        expect(circusVersion).toBe('29.7.0');
        expect(pkg.devDependencies['jest-circus']).toBe(`^${circusVersion}`);
        expect(lock.packages[''].devDependencies['jest-circus']).toBe(`^${circusVersion}`);
    });

    test('compactV8CoverageEntries + reporter two-stage compaction matches batch mergeProcessCovs across non-block promotion', () => {
        const url = 'file:///repo/public/script.js';
        const transform = { code: 'export function branchy() {}', wrapperLength: 0 };
        const nonBlockA = makeFunctionsScriptCov('1', url, [
            { functionName: 'branchy', isBlockCoverage: false, ranges: [{ startOffset: 0, endOffset: 100, count: 1 }] },
        ]);
        const nonBlockB = makeFunctionsScriptCov('2', url, [
            { functionName: 'branchy', isBlockCoverage: false, ranges: [{ startOffset: 0, endOffset: 100, count: 2 }] },
        ]);
        const nonBlockD = makeFunctionsScriptCov('3', url, [
            { functionName: 'branchy', isBlockCoverage: false, ranges: [{ startOffset: 0, endOffset: 100, count: 4 }] },
        ]);
        const blockC = makeFunctionsScriptCov('4', url, [
            {
                functionName: 'branchy',
                isBlockCoverage: true,
                ranges: [
                    { startOffset: 0, endOffset: 100, count: 1 },
                    { startOffset: 50, endOffset: 100, count: 0 },
                ],
            },
        ]);

        const rawWorker1 = [
            { codeTransformResult: transform, result: cloneScriptCov(nonBlockA) },
            { codeTransformResult: transform, result: cloneScriptCov(nonBlockB) },
        ];
        const worker1Compacted = compactV8CoverageEntries(rawWorker1);
        expect(worker1Compacted).toHaveLength(1);
        expect(worker1Compacted[0].codeTransformResult).toBe(transform);
        expect(worker1Compacted[0]._promotedNonBlockKeys).toEqual(['0;100']);

        const runTwoStage = (rawWorkerBatches) => {
            const reporter = new V8CoverageCompactReporter();
            const collected = [];
            for (const rawBatch of rawWorkerBatches) {
                const cloned = rawBatch.map(entry => ({
                    codeTransformResult: entry.codeTransformResult,
                    result: entry.result ? cloneScriptCov(entry.result) : entry.result,
                }));
                const workerOut = compactV8CoverageEntries(cloned);
                const testResult = { v8Coverage: workerOut };
                reporter.onTestFileResult({}, testResult);
                collected.push(testResult.v8Coverage);
            }
            reporter.onRunComplete();
            const processCovs = collected
                .filter(entries => entries.length > 0)
                .map(entries => ({ result: entries.map(entry => entry.result) }));
            return { collected, merged: mergeProcessCovs(processCovs) };
        };

        const twoNonBlockOnly = [[{ codeTransformResult: transform, result: nonBlockA }, { codeTransformResult: transform, result: nonBlockB }]];
        const twoStageOnly = runTwoStage(twoNonBlockOnly);
        expect(twoStageOnly.merged).toEqual(runBatch(twoNonBlockOnly));
        expect(twoStageOnly.collected[0][0]._promotedNonBlockKeys).toBeUndefined();

        const twoNonBlockThenBlock = [
            [{ codeTransformResult: transform, result: nonBlockA }, { codeTransformResult: transform, result: nonBlockB }],
            [{ codeTransformResult: transform, result: blockC }],
        ];
        expect(runTwoStage(twoNonBlockThenBlock).merged).toEqual(runBatch(twoNonBlockThenBlock));

        const twoNonBlockThenMoreNonBlockThenBlock = [
            [{ codeTransformResult: transform, result: nonBlockA }, { codeTransformResult: transform, result: nonBlockB }],
            [{ codeTransformResult: transform, result: nonBlockD }],
            [{ codeTransformResult: transform, result: blockC }],
        ];
        expect(runTwoStage(twoNonBlockThenMoreNonBlockThenBlock).merged).toEqual(runBatch(twoNonBlockThenMoreNonBlockThenBlock));

        const blockZeroA = makeFunctionsScriptCov('5', url, [
            { functionName: 'uncalled', isBlockCoverage: true, ranges: [{ startOffset: 0, endOffset: 50, count: 0 }] },
        ]);
        const blockZeroB = makeFunctionsScriptCov('6', url, [
            { functionName: 'uncalled', isBlockCoverage: true, ranges: [{ startOffset: 0, endOffset: 50, count: 0 }] },
        ]);
        const nonBlockUncalled = makeFunctionsScriptCov('7', url, [
            { functionName: 'uncalled', isBlockCoverage: false, ranges: [{ startOffset: 0, endOffset: 50, count: 3 }] },
        ]);

        const workerZeroBlock = compactV8CoverageEntries([
            { codeTransformResult: transform, result: cloneScriptCov(blockZeroA) },
            { codeTransformResult: transform, result: cloneScriptCov(blockZeroB) },
        ]);
        expect(workerZeroBlock).toHaveLength(1);
        expect(workerZeroBlock[0].result.functions[0].isBlockCoverage).toBe(false);
        expect(workerZeroBlock[0]._demotedBlockKeys).toEqual(['0;50']);

        const zeroBlockAlone = [[{ codeTransformResult: transform, result: blockZeroA }, { codeTransformResult: transform, result: blockZeroB }]];
        const twoStageZeroAlone = runTwoStage(zeroBlockAlone);
        expect(twoStageZeroAlone.merged).toEqual(runBatch(zeroBlockAlone));
        expect(twoStageZeroAlone.collected[0][0]._demotedBlockKeys).toBeUndefined();

        const zeroBlockThenNonBlock = [
            [{ codeTransformResult: transform, result: blockZeroA }, { codeTransformResult: transform, result: blockZeroB }],
            [{ codeTransformResult: transform, result: nonBlockUncalled }],
        ];
        expect(runTwoStage(zeroBlockThenNonBlock).merged).toEqual(runBatch(zeroBlockThenNonBlock));

        const nonBlockThenZeroBlock = [
            [{ codeTransformResult: transform, result: nonBlockUncalled }],
            [{ codeTransformResult: transform, result: blockZeroA }, { codeTransformResult: transform, result: blockZeroB }],
        ];
        expect(runTwoStage(nonBlockThenZeroBlock).merged).toEqual(runBatch(nonBlockThenZeroBlock));
    });

    test('jest.config.json wires v8-coverage-compact-test-runner and worker wrapper compacts only under V8 coverage', () => {
        const jestConfig = JSON.parse(fs.readFileSync(path.join(testsDir, 'jest.config.json'), 'utf8'));
        expect(jestConfig.testRunner).toBe('<rootDir>/tests/support/util/v8-coverage-compact-test-runner.js');
        expect(typeof v8CoverageCompactTestRunner).toBe('function');

        const url = 'file:///repo/public/script.js';
        const rawEntries = [
            { codeTransformResult: { code: 'a' }, result: makeScriptCov(url, 1, [{ startOffset: 0, endOffset: 100, count: 1 }]) },
            { codeTransformResult: { code: 'a' }, result: makeScriptCov(url, 2, [{ startOffset: 0, endOffset: 100, count: 2 }]) },
        ];

        const originalFn = () => rawEntries.map(e => ({ codeTransformResult: e.codeTransformResult, result: cloneScriptCov(e.result) }));
        const disabledRuntime = { getAllV8CoverageInfoCopy: originalFn };
        expect(installWorkerV8CoverageCompaction({ collectCoverage: false, coverageProvider: 'v8' }, disabledRuntime)).toBe(false);
        expect(disabledRuntime.getAllV8CoverageInfoCopy).toBe(originalFn);

        const babelRuntime = { getAllV8CoverageInfoCopy: originalFn };
        expect(installWorkerV8CoverageCompaction({ collectCoverage: true, coverageProvider: 'babel' }, babelRuntime)).toBe(false);
        expect(babelRuntime.getAllV8CoverageInfoCopy).toBe(originalFn);

        const v8Runtime = { getAllV8CoverageInfoCopy: originalFn };
        expect(installWorkerV8CoverageCompaction({ collectCoverage: true, coverageProvider: 'v8' }, v8Runtime)).toBe(true);
        const compacted = v8Runtime.getAllV8CoverageInfoCopy();
        expect(compacted).toHaveLength(1);
        expect(compacted[0].result.functions[0].ranges[0].count).toBe(3);
    });
});
