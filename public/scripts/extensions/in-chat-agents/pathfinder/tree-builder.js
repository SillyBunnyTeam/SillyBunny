import { addEntryToNode, saveTree, getTree, isEntryEligible } from './tree-store.js';
import { createLayoutNode, getEntryPlacement, readTreeLayout } from './tree-layout.js';

function getCategory(entry) {
    const title = String(entry.comment || entry.key?.[0] || `Entry ${entry.uid}`).trim();
    if (/^\[Tracker\]/i.test(title)) return 'Trackers';
    if (/^\[Summary\]/i.test(title)) return 'Summaries';
    if (/^(character|npc|creature|faction)/i.test(title)) return 'Characters';
    if (/^(location|place|area|room|building|city|town|dungeon)/i.test(title)) return 'Locations';
    if (/^(rule|mechanic|system|magic|combat|skill)/i.test(title)) return 'World Rules';
    return 'Uncategorized';
}

export function deriveTreeFromMetadata(bookName, bookData, cachedTree = null) {
    const layout = readTreeLayout(bookData);
    const nodes = new Map();
    const categories = new Map();
    const restore = (stored, runtime = false) => {
        const node = createLayoutNode(bookName, stored.name, stored.description, runtime ? stored.localId : stored.id);
        if (stored.generatedCategory !== undefined) {
            node.generatedCategory = stored.generatedCategory;
            categories.set(node.generatedCategory, node);
        }
        nodes.set(node.localId, node);
        node.children = (stored.children || []).map(child => restore(child, runtime));
        return node;
    };
    const tree = layout ? restore(layout)
        : layout === undefined && cachedTree ? restore(cachedTree, true)
            : createLayoutNode(bookName, 'Root', 'Top-level waypoint map', 'root');
    nodes.set(tree.localId, tree);

    const seen = new Set();
    for (const entry of Object.values(bookData?.entries || {})) {
        if (!isEntryEligible(entry) || seen.has(entry.uid)) continue;
        seen.add(entry.uid);
        let target = nodes.get(getEntryPlacement(entry));
        if (!target) {
            const category = getCategory(entry);
            target = categories.get(category);
            if (!target) {
                let localId = `category_${category.replaceAll(' ', '_')}`;
                while (nodes.has(localId)) localId += '_';
                target = createLayoutNode(bookName, category, `${category} waypoint`, localId);
                target.generatedCategory = category;
                nodes.set(localId, target);
                categories.set(category, target);
                tree.children.push(target);
            }
        }
        addEntryToNode(target, entry.uid);
    }
    return tree;
}

export async function buildTreeFromMetadata(bookName, bookData) {
    const tree = deriveTreeFromMetadata(bookName, bookData);
    saveTree(bookName, tree);
    return tree;
}

export async function getTreeWithAutoBuild(bookName) {
    const cachedTree = getTree(bookName);
    if (cachedTree) return cachedTree;
    try {
        const bookData = await window?.SillyTavern?.getContext?.()?.loadWorldInfo?.(bookName);
        return bookData?.entries ? await buildTreeFromMetadata(bookName, bookData) : null;
    } catch {
        return null;
    }
}
