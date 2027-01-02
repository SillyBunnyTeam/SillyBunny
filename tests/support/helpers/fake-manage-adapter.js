/**
 * An in-memory collection adapter for the Manage list tests (`public/scripts/sillybunny-manage/`). It holds plain data and
 * records every call, so a test sees what the list asked of its host.
 */

const sentence = count => (count === 1 ? 'Delete this widget? This cannot be undone.' : `Delete ${count} widgets? This cannot be undone.`);

/**
 * @param {object} [options]
 * @param {string[]} [options.names] The items, in order. An item's key is its name in lower case.
 * @param {string|null} [options.current] The key of the item in use.
 * @param {Record<string, string>} [options.unselectable] Key to the badge that says why the item cannot be selected.
 * @param {string[]} [options.failing] Keys that the Delete action fails to delete.
 * @param {boolean} [options.canOpen=true]
 * @param {boolean} [options.canRemove=true] Whether Delete is the remove action of a row.
 * @param {boolean} [options.withExport=false] Adds an Export action that needs no confirmation.
 * @param {{ label: string }[]|null} [options.commands=null] The collection commands of the header menu.
 */
export function createFakeAdapter({ names = ['Alpha', 'Beta', 'Gamma'], current = null, unselectable = {}, failing = [], canOpen = true, canRemove = true, withExport = false, commands = null } = {}) {
    const store = names.map(name => ({ key: name.toLowerCase(), label: name }));
    const listeners = new Set();
    const calls = { list: 0, open: [], delete: [], export: [], confirm: [], choose: [] };
    let inUse = current;
    let deferred = null;

    const adapter = {
        id: 'fake',
        title: () => 'Widgets',
        failure: () => 'Your widgets could not be listed',
        icon: 'fa-solid fa-puzzle-piece',
        emptyTitle: () => 'No Widgets',
        noun: { one: 'widget', many: 'widgets' },
        calls,
        store,
        async list() {
            calls.list += 1;
            return store.map(item => ({
                ...item,
                current: item.key === inUse,
                selectable: !(item.key in unselectable),
                badge: unselectable[item.key],
                subtitle: item.subtitle,
            }));
        },
        subscribe(onChange) {
            listeners.add(onChange);
            return () => listeners.delete(onChange);
        },
        emit() {
            for (const listener of listeners) listener();
        },
        get listenerCount() { return listeners.size; },
        /** Holds the next Delete run until `release()` is called, to look at the list while an action runs. */
        hold() {
            let release;
            deferred = new Promise(resolve => { release = resolve; });
            return release;
        },
        setCurrent(key) { inUse = key; },
        actions: [
            {
                id: 'delete',
                label: 'Delete',
                icon: 'fa-solid fa-trash',
                danger: true,
                remove: canRemove,
                confirm(count) {
                    calls.confirm.push(count);
                    return { text: sentence(count), confirmLabel: 'Delete' };
                },
                failure: (failed, total) => `${failed} of ${total} items could not be deleted`,
                async run(keys) {
                    calls.delete.push([...keys]);
                    if (deferred) await deferred;
                    const done = [];
                    const failed = [];
                    for (const key of keys) {
                        if (failing.includes(key)) {
                            failed.push(key);
                            continue;
                        }
                        const index = store.findIndex(item => item.key === key);
                        if (index >= 0) store.splice(index, 1);
                        done.push(key);
                    }
                    return { done, failed };
                },
            },
            ...(withExport ? [{
                id: 'export',
                label: 'Export',
                icon: 'fa-solid fa-file-export',
                failure: (failed, total) => `${failed} of ${total} items could not be exported`,
                choose(keys, context) {
                    calls.choose.push({ keys: [...keys], context });
                    return Promise.resolve('zip');
                },
                async run(keys, choice) {
                    calls.export.push({ keys: [...keys], choice });
                    return { done: [...keys], failed: [] };
                },
            }] : []),
        ],
    };
    if (canOpen) adapter.open = async item => { calls.open.push(item.key); };
    if (commands) adapter.collectionCommands = () => commands;
    return adapter;
}
