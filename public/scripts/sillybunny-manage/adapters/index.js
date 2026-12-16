import { importOrReport } from '../../deferred-module.js';

/**
 * The collections that have a Manage window: an id, and the loader of the module that builds the adapter of that id. A module
 * exports `createAdapter(id)`, so one module can serve several ids (the preset kinds). Nothing loads until `loadManageAdapter()`
 * asks for an id, which keeps every adapter out of start-up and lets any host (a window now, a Library page later) mount a list
 * for an id without importing the adapter's own code.
 * @type {Readonly<Record<string, () => Promise<{ createAdapter: (id: string) => object }>>>}
 */
const MANAGE_ADAPTERS = Object.freeze({
    lorebooks: () => import('./lorebooks.js'),
    openai: () => import('./presets.js'),
    textgenerationwebui: () => import('./presets.js'),
    kobold: () => import('./presets.js'),
    novel: () => import('./presets.js'),
    sysprompt: () => import('./presets.js'),
    instruct: () => import('./presets.js'),
    context: () => import('./presets.js'),
    reasoning: () => import('./presets.js'),
    'connection-profiles': () => import('./connection-profiles.js'),
    'quick-reply-sets': () => import('./quick-reply-sets.js'),
    'regex-presets': () => import('./regex-presets.js'),
});

/**
 * @param {string} id
 * @param {Record<string, () => Promise<{ createAdapter: (id: string) => object }>>} [registry]
 * @returns {Promise<object|undefined>} The adapter, or undefined for an id that is not registered or a module that failed to load (reported once).
 */
export async function loadManageAdapter(id, registry = MANAGE_ADAPTERS) {
    const load = Object.hasOwn(registry, id) ? registry[id] : null;
    if (!load) return undefined;
    const module = await importOrReport(load(), `the ${id} list`);
    return module?.createAdapter(id);
}
