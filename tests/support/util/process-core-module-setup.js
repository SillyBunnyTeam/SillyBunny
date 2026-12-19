// Jest's ESM runtime builds the namespace of a core module in two steps. It reads the export names from
// `Object.keys(process)` when it creates the module, and it copies `Object.entries(process)` into the
// namespace after an `await`. Code that adds an own enumerable key to `process` between the two steps makes
// the copy fail with "Export '<key>' is not defined in module", and the whole test file fails to run.
// signal-exit v3 adds `__signal_exit_emitter__` and `emit` when it loads, and proper-lockfile loads it from
// a CommonJS `require` while sibling imports of the same file still link. Both specifiers have their own
// cache entry. Loading them here, before any test file, means that a later import in the same module
// registry gets the finished namespace. `jest.resetModules()` and `jest.isolateModulesAsync()` start a new
// registry, so an import after them builds the namespace again.
await import('node:process');
await import('process');
