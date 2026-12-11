import { createRequire } from 'node:module';
import { compactV8CoverageEntries } from './v8-coverage-compact-reporter.js';
import { failOnWorkingDirectoryLeak } from './working-directory-guard.js';

const require = createRequire(import.meta.url);
const jestCircusRunner = require('jest-circus/runner');

/**
 * Wraps `runtime.getAllV8CoverageInfoCopy()` when V8 coverage collection is
 * enabled so duplicate module imports within one test file are compacted before
 * Jest serializes the worker result over JSON IPC.
 * @param {{ collectCoverage?: boolean, coverageProvider?: string }} globalConfig
 * @param {{ getAllV8CoverageInfoCopy?: () => any[] }} runtime
 * @returns {boolean} True when compaction was attached to `runtime`.
 */
export function installWorkerV8CoverageCompaction(globalConfig, runtime) {
    if (
        !globalConfig?.collectCoverage
        || globalConfig.coverageProvider !== 'v8'
        || typeof runtime?.getAllV8CoverageInfoCopy !== 'function'
    ) {
        return false;
    }

    const originalGetAllV8CoverageInfoCopy = runtime.getAllV8CoverageInfoCopy.bind(runtime);
    runtime.getAllV8CoverageInfoCopy = () => compactV8CoverageEntries(originalGetAllV8CoverageInfoCopy());
    return true;
}

/**
 * Wraps `jest-circus/runner` so V8 coverage entries for repeated module imports
 * inside a single test file are merged per URL before Jest's worker sends the
 * result over JSON IPC. Without worker-side compaction, suites that reset and
 * re-import large modules repeat the full `codeTransformResult` source string
 * per snapshot and overflow V8's maximum JSON string length. It also fails a
 * file that leaves the working directory changed.
 * @param {object} globalConfig
 * @param {object} projectConfig
 * @param {object} environment
 * @param {{ getAllV8CoverageInfoCopy?: () => any[] }} runtime
 * @param {string} testPath
 * @param {Function} sendMessageToJest
 * @returns {Promise<any>}
 */
export default async function v8CoverageCompactTestRunner(
    globalConfig,
    projectConfig,
    environment,
    runtime,
    testPath,
    sendMessageToJest,
) {
    installWorkerV8CoverageCompaction(globalConfig, runtime);

    return failOnWorkingDirectoryLeak(testPath, () => jestCircusRunner(
        globalConfig,
        projectConfig,
        environment,
        runtime,
        testPath,
        sendMessageToJest,
    ));
}
