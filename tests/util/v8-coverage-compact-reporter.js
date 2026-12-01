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
 * `reporters` list and disables main-process cross-file compaction and
 * promoted/demoted block-flag reconciliation while worker-side compaction still
 * runs, unless this reporter is included explicitly alongside `"default"`.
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
 * `isBlockCoverage: true` and demotion of merged zero-count block functions to
 * `isBlockCoverage: false` never corrupt cross-file precedence.
 * @param {{
 *   holder: { codeTransformResult: any, result: import('@bcoe/v8-coverage').ScriptCov },
 *   funcStates: Map<string, { hasBlock: boolean, funcCov: import('@bcoe/v8-coverage').FunctionCov }>,
 * }} scriptState
 * @param {Array<{ scriptCov: import('@bcoe/v8-coverage').ScriptCov, promotedNonBlockKeys?: Set<string>, demotedBlockKeys?: Set<string> }>} scriptItems
 */
function mergeIntoScriptState(scriptState, scriptItems) {
    const { funcStates, holder } = scriptState;

    for (const item of scriptItems) {
        const scriptCov = item?.scriptCov;
        const promotedNonBlockKeys = item?.promotedNonBlockKeys;
        const demotedBlockKeys = item?.demotedBlockKeys;
        if (!Array.isArray(scriptCov?.functions)) {
            continue;
        }
        for (const rawFuncCov of scriptCov.functions) {
            if (!Array.isArray(rawFuncCov?.ranges) || rawFuncCov.ranges.length === 0) {
                continue;
            }
            // Normalize first so unsorted ranges place the root range at index 0 before keying or merging.
            const normalized = mergeFunctionCovs([rawFuncCov]);
            const rootKey = getFunctionRootKey(normalized);
            if (!normalized || !rootKey) {
                continue;
            }
            const incomingIsBlock = (Boolean(rawFuncCov.isBlockCoverage) || Boolean(demotedBlockKeys?.has(rootKey)))
                && !promotedNonBlockKeys?.has(rootKey);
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

/**
 * Merges duplicate source URLs within one test file's V8 coverage array before
 * Jest serializes the worker result over JSON IPC, preventing suites that reset
 * and re-import large modules from exceeding V8's maximum JSON string length.
 * Preserves `_promotedNonBlockKeys` and `_demotedBlockKeys` metadata so
 * cross-file merging matches batch `mergeProcessCovs` in both block-flag
 * directions.
 * @param {Array<{ codeTransformResult?: any, result?: import('@bcoe/v8-coverage').ScriptCov, _promotedNonBlockKeys?: string[], _demotedBlockKeys?: string[] }>} entries
 */
export function compactV8CoverageEntries(entries) {
    if (!Array.isArray(entries) || entries.length <= 1) {
        return entries;
    }

    /** @type {Map<string, { codeTransformResult: any, items: Array<{ scriptCov: import('@bcoe/v8-coverage').ScriptCov, promotedNonBlockKeys?: Set<string>, demotedBlockKeys?: Set<string> }> }>} */
    const grouped = new Map();
    const compacted = [];

    for (const entry of entries) {
        const url = entry?.result?.url;
        if (!url) {
            compacted.push(entry);
            continue;
        }
        let group = grouped.get(url);
        if (!group) {
            group = { codeTransformResult: entry.codeTransformResult, items: [] };
            grouped.set(url, group);
        } else if (!group.codeTransformResult && entry.codeTransformResult) {
            group.codeTransformResult = entry.codeTransformResult;
        }
        group.items.push({
            scriptCov: entry.result,
            promotedNonBlockKeys: Array.isArray(entry._promotedNonBlockKeys)
                ? new Set(entry._promotedNonBlockKeys)
                : undefined,
            demotedBlockKeys: Array.isArray(entry._demotedBlockKeys)
                ? new Set(entry._demotedBlockKeys)
                : undefined,
        });
    }

    for (const group of grouped.values()) {
        const firstScript = group.items[0]?.scriptCov;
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
        mergeIntoScriptState(scriptState, group.items);
        const promotedNonBlockKeys = [];
        const demotedBlockKeys = [];
        for (const [rootKey, state] of scriptState.funcStates.entries()) {
            if (!state.hasBlock && state.funcCov.isBlockCoverage) {
                promotedNonBlockKeys.push(rootKey);
            } else if (state.hasBlock && !state.funcCov.isBlockCoverage) {
                demotedBlockKeys.push(rootKey);
            }
        }
        if (promotedNonBlockKeys.length > 0) {
            scriptState.holder._promotedNonBlockKeys = promotedNonBlockKeys;
        }
        if (demotedBlockKeys.length > 0) {
            scriptState.holder._demotedBlockKeys = demotedBlockKeys;
        }
        compacted.push(scriptState.holder);
    }

    return compacted;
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
     * @param {{ v8Coverage?: Array<{ codeTransformResult?: any, result?: import('@bcoe/v8-coverage').ScriptCov, _promotedNonBlockKeys?: string[], _demotedBlockKeys?: string[] }> }} testResult
     */
    onTestFileResult(_test, testResult) {
        const entries = testResult?.v8Coverage;
        if (!Array.isArray(entries) || entries.length === 0) {
            return;
        }

        /** @type {Map<string, { codeTransformResult: any, items: Array<{ scriptCov: import('@bcoe/v8-coverage').ScriptCov, promotedNonBlockKeys?: Set<string>, demotedBlockKeys?: Set<string> }> }>} */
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
                group = { codeTransformResult: entry.codeTransformResult, items: [] };
                grouped.set(url, group);
            } else if (!group.codeTransformResult && entry.codeTransformResult) {
                group.codeTransformResult = entry.codeTransformResult;
            }
            group.items.push({
                scriptCov: entry.result,
                promotedNonBlockKeys: Array.isArray(entry._promotedNonBlockKeys)
                    ? new Set(entry._promotedNonBlockKeys)
                    : undefined,
                demotedBlockKeys: Array.isArray(entry._demotedBlockKeys)
                    ? new Set(entry._demotedBlockKeys)
                    : undefined,
            });
        }

        const firstSeenEntries = [...passthrough];

        for (const [url, group] of grouped.entries()) {
            const existing = this._byUrl.get(url);
            if (existing) {
                mergeIntoScriptState(existing, group.items);
                if (!existing.holder.codeTransformResult && group.codeTransformResult) {
                    existing.holder.codeTransformResult = group.codeTransformResult;
                }
            } else {
                const firstScript = group.items[0]?.scriptCov;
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
                mergeIntoScriptState(scriptState, group.items);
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
