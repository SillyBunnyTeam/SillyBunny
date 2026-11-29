import { compareFunctionCovs, mergeFunctionCovs } from '@bcoe/v8-coverage';

/**
 * Compacts Jest V8 coverage incrementally per source URL before Jest's built-in
 * `CoverageReporter` stores `testResult.v8Coverage`.
 *
 * Jest 29's `CoverageReporter` buffers every test file's raw `v8Coverage` array
 * in `_v8CoverageResults` and merges them only after all suites finish. Under
 * `--experimental-vm-modules`, suites that reset and re-import large modules emit
 * repeated unmerged `ScriptCov` snapshots and exhaust the default Node main-process
 * heap before the run completes.
 *
 * Because Jest dispatches configured reporters before its internal `CoverageReporter`,
 * this reporter merges each URL into the first-seen entry holder and drops duplicate
 * URLs from subsequent `testResult.v8Coverage` arrays. That keeps coverage memory
 * bounded by the unique source file count while matching batch `mergeProcessCovs`.
 *
 * Caveat: passing `--reporters=...` on the Jest CLI overrides the configured
 * `reporters` list and disables compaction unless this reporter is included
 * explicitly alongside `"default"`.
 */

/**
 * Returns the root range key (`startOffset;endOffset`) that `@bcoe/v8-coverage`
 * uses to match functions across script snapshots.
 * @param {import('@bcoe/v8-coverage').FunctionCov} funcCov
 * @returns {string | null}
 */
function getFunctionRootKey(funcCov) {
    const rootRange = funcCov?.ranges?.[0];
    if (!rootRange) {
        return null;
    }
    return `${rootRange.startOffset};${rootRange.endOffset}`;
}

/**
 * Tracks per-function block coverage separately from merged output so
 * `@bcoe/v8-coverage`'s promotion of merged non-block functions to
 * `isBlockCoverage: true` never masks a later block-level snapshot.
 * @param {{
 *   holder: { codeTransformResult: any, result: import('@bcoe/v8-coverage').ScriptCov },
 *   funcStates: Map<string, { hasBlock: boolean, funcCov: import('@bcoe/v8-coverage').FunctionCov }>,
 * }} scriptState
 * @param {import('@bcoe/v8-coverage').ScriptCov[]} scriptCovs
 */
function mergeIntoScriptState(scriptState, scriptCovs) {
    const { funcStates, holder } = scriptState;

    for (const scriptCov of scriptCovs) {
        if (!Array.isArray(scriptCov?.functions)) {
            continue;
        }
        for (const rawFuncCov of scriptCov.functions) {
            if (!Array.isArray(rawFuncCov?.ranges) || rawFuncCov.ranges.length === 0) {
                continue;
            }
            const incomingIsBlock = Boolean(rawFuncCov.isBlockCoverage);
            // Normalize first so unsorted ranges place the root range at index 0 before keying or merging.
            const normalized = mergeFunctionCovs([rawFuncCov]);
            const rootKey = getFunctionRootKey(normalized);
            if (!normalized || !rootKey) {
                continue;
            }
            const existing = funcStates.get(rootKey);

            if (!existing || (!existing.hasBlock && incomingIsBlock)) {
                funcStates.set(rootKey, {
                    hasBlock: incomingIsBlock,
                    funcCov: normalized,
                });
                continue;
            }

            if (existing.hasBlock && !incomingIsBlock) {
                continue;
            }

            const merged = mergeFunctionCovs([existing.funcCov, normalized]);
            if (merged) {
                existing.funcCov = merged;
            }
        }
    }

    const functions = [...funcStates.values()].map(state => state.funcCov);
    functions.sort(compareFunctionCovs);
    holder.result = {
        scriptId: holder.result.scriptId,
        url: holder.result.url,
        functions,
    };
}

export default class V8CoverageCompactReporter {
    constructor() {
        /**
         * @type {Map<string, {
         *   holder: { codeTransformResult: any, result: import('@bcoe/v8-coverage').ScriptCov },
         *   funcStates: Map<string, { hasBlock: boolean, funcCov: import('@bcoe/v8-coverage').FunctionCov }>,
         * }>}
         */
        this._byUrl = new Map();
    }

    /**
     * @param {unknown} _test
     * @param {{ v8Coverage?: Array<{ codeTransformResult?: any, result?: import('@bcoe/v8-coverage').ScriptCov }> }} testResult
     */
    onTestFileResult(_test, testResult) {
        const entries = testResult?.v8Coverage;
        if (!Array.isArray(entries) || entries.length === 0) {
            return;
        }

        /** @type {Map<string, { codeTransformResult: any, results: import('@bcoe/v8-coverage').ScriptCov[] }>} */
        const grouped = new Map();
        const passthrough = [];

        for (const entry of entries) {
            const url = entry?.result?.url;
            if (!url) {
                passthrough.push(entry);
                continue;
            }
            let group = grouped.get(url);
            if (!group) {
                group = { codeTransformResult: entry.codeTransformResult, results: [] };
                grouped.set(url, group);
            } else if (!group.codeTransformResult && entry.codeTransformResult) {
                group.codeTransformResult = entry.codeTransformResult;
            }
            group.results.push(entry.result);
        }

        const firstSeenEntries = [...passthrough];

        for (const [url, group] of grouped.entries()) {
            const existing = this._byUrl.get(url);
            if (existing) {
                mergeIntoScriptState(existing, group.results);
                if (!existing.holder.codeTransformResult && group.codeTransformResult) {
                    existing.holder.codeTransformResult = group.codeTransformResult;
                }
            } else {
                const firstScript = group.results[0];
                if (!firstScript) {
                    continue;
                }
                const scriptState = {
                    holder: {
                        codeTransformResult: group.codeTransformResult,
                        result: {
                            scriptId: firstScript.scriptId,
                            url: firstScript.url,
                            functions: [],
                        },
                    },
                    funcStates: new Map(),
                };
                mergeIntoScriptState(scriptState, group.results);
                this._byUrl.set(url, scriptState);
                firstSeenEntries.push(scriptState.holder);
            }
        }

        testResult.v8Coverage = firstSeenEntries;
    }

    onRunComplete() {
        this._byUrl.clear();
    }
}
