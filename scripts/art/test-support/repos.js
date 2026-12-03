import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { encode } from '../lib/codec.js';
import { isDerived } from '../lib/derive.js';
import { KEY_SOURCES } from '../lib/keys.js';
import { MANIFEST_PATH, MASTER_ROOT, outputsOf, readManifest } from '../lib/manifest.js';
import { REPO_ROOT } from './pictures.js';

/** The files of default/content that the managed manifest reads beside the cards and the expression packs. */
const MANAGED_FILES = Object.freeze(['sillybunny-managed.json', 'SillyBunny Lexicon.json']);

/**
 * A scratch folder that is removed when the test ends, passed or not.
 * @param {import('node:test').TestContext} t
 */
export function tempDir(t, prefix = 'sb-art-') {
    const folder = mkdtempSync(join(tmpdir(), prefix));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    return folder;
}

/**
 * A scratch checkout with the art folder, every output of a derived asset, the managed content and the files that hold the cache keys, so a
 * test can write without touching the real checkout. With `pinned`, the pinned files come too, so `check` passes on it.
 * @param {import('node:test').TestContext} t
 * @param {{ pinned?: boolean }} [options]
 */
export function copyOfArt(t, { pinned = false } = {}) {
    const root = tempDir(t, 'sb-art-copy-');
    cpSync(join(REPO_ROOT, 'assets-src/art'), join(root, 'assets-src/art'), { recursive: true });
    const { manifest } = readManifest(REPO_ROOT);
    const keyFiles = Object.values(KEY_SOURCES).flat().map(({ file }) => file);
    const outputs = Object.values(manifest.assets).filter((asset) => pinned || isDerived(asset)).flatMap((asset) => outputsOf(asset).map(({ path }) => path));
    for (const file of MANAGED_FILES) {
        mkdirSync(join(root, 'default/content'), { recursive: true });
        cpSync(join(REPO_ROOT, 'default/content', file), join(root, 'default/content', file));
    }
    for (const path of new Set([...outputs, ...keyFiles])) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        cpSync(join(REPO_ROOT, path), join(root, path));
    }
    return root;
}

/**
 * A scratch checkout made of the given files. A raster is written as PNG, an object as JSON, a string as it is.
 * @param {import('node:test').TestContext} t
 * @param {Record<string, import('../lib/raster.js').Raster | Buffer | string | object>} files Paths relative to the root.
 */
export async function fixtureRepo(t, files) {
    const root = tempDir(t, 'sb-art-fixture-');
    for (const [path, content] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), await toBytes(content));
    }
    return root;
}

/** Writes a manifest into a scratch checkout as the CLI writes it. */
export function writeFixtureManifest(root, manifest) {
    mkdirSync(dirname(join(root, MANIFEST_PATH)), { recursive: true });
    writeFileSync(join(root, MANIFEST_PATH), `${JSON.stringify(manifest, null, 4)}\n`);
}

async function toBytes(content) {
    if (typeof content === 'string' || Buffer.isBuffer(content)) {
        return content;
    }
    if (content?.data && Number.isInteger(content.width)) {
        return encode(content, 'png');
    }
    return `${JSON.stringify(content, null, 4)}\n`;
}

/**
 * The pin of the files that a card or a pack entry derives: what the manifest held for them before their masters were delivered.
 * @param {any} asset A card entry, a pack entry or a pin.
 */
export function pinnedFrom(asset) {
    const outputs = asset.type === 'pack' ? Object.values(asset.frames).flatMap((frame) => frame.outputs) : asset.outputs;
    return { type: 'pinned', key: null, reason: 'Built elsewhere.', outputs: outputs.map(({ path, sha256: digest }) => ({ path, sha256: digest })) };
}

/**
 * Puts the card and pack entries `ids` of a copy's manifest back to pins and removes their masters and records from the copy, so that a
 * test that builds its own card or pack entry has one derived entry of that kind, as the checkout had before these were delivered.
 * @param {string} root The copy.
 * @param {{ assets: Record<string, any> }} manifest The copy's manifest, changed in place; the caller writes it.
 * @param {string[]} ids
 */
export function pinBack(root, manifest, ids) {
    for (const id of ids) {
        const asset = manifest.assets[id];
        const masters = asset.type === 'pack' ? Object.values(asset.frames).map(({ master }) => master) : asset.master ? [asset.master] : [];
        for (const master of masters) {
            rmSync(join(root, MASTER_ROOT, master), { force: true });
            rmSync(join(root, MASTER_ROOT, master.replace(/\.png$/, '.provenance.json')), { force: true });
        }
        manifest.assets[id] = pinnedFrom(asset);
    }
}
