import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// Fixtures shared by the release asset seeder tests: a USTAR/PAX archive builder and the seeder shim that skips attestation.
const TEST_SEEDER_SHIM = [
    'import process from \'node:process\';',
    'import { parseSeedReleaseAssetsArgs, seedReleaseAssets } from \'./seed-release-assets.real.js\';',
    'const result = await seedReleaseAssets({ ...parseSeedReleaseAssetsArgs(process.argv.slice(2)), verifyAttestation: () => {} });',
    'if (!result.ok) { process.exitCode = 1; }',
    '',
].join('\n');

export function installTestSeeder(scriptsDir) {
    fs.copyFileSync(path.join(repoRoot, 'scripts', 'seed-release-assets.js'), path.join(scriptsDir, 'seed-release-assets.real.js'));
    fs.writeFileSync(path.join(scriptsDir, 'seed-release-assets.js'), TEST_SEEDER_SHIM);
}

export function sha256Hex(data) {
    return crypto.createHash('sha256').update(data).digest('hex');
}

function makePaxRecord(key, value) {
    const body = ` ${key}=${value}\n`;
    let length = Buffer.byteLength(body, 'utf8') + 1;
    while (true) {
        const candidate = `${length}${body}`;
        const actualLength = Buffer.byteLength(candidate, 'utf8');
        if (actualLength === length) {
            return Buffer.from(candidate, 'utf8');
        }
        length = actualLength;
    }
}

function makeUstarHeader({ name, typeflag = '0', size = 0, linkname = '' }) {
    const header = Buffer.alloc(512, 0);
    Buffer.from(name, 'utf8').copy(header, 0, 0, Math.min(100, Buffer.byteLength(name, 'utf8')));
    Buffer.from('0000644\0', 'ascii').copy(header, 100);
    Buffer.from('0000000\0', 'ascii').copy(header, 108);
    Buffer.from('0000000\0', 'ascii').copy(header, 116);
    Buffer.from(`${size.toString(8).padStart(11, '0')}\0`, 'ascii').copy(header, 124);
    Buffer.from(`${(0).toString(8).padStart(11, '0')}\0`, 'ascii').copy(header, 136);
    header.fill(0x20, 148, 156);
    header[156] = typeflag.charCodeAt(0);
    if (linkname) {
        Buffer.from(linkname, 'utf8').copy(header, 157, 0, Math.min(100, Buffer.byteLength(linkname, 'utf8')));
    }
    Buffer.from('ustar\0', 'ascii').copy(header, 257);
    Buffer.from('00', 'ascii').copy(header, 263);

    let checksum = 0;
    for (let i = 0; i < 512; i += 1) {
        checksum += header[i];
    }
    Buffer.from(`${checksum.toString(8).padStart(6, '0')}\0 `, 'ascii').copy(header, 148);
    return header;
}

function pushBlockPadded(blocks, buffer) {
    if (buffer.length > 0) {
        blocks.push(buffer);
        const remainder = buffer.length % 512;
        if (remainder !== 0) {
            blocks.push(Buffer.alloc(512 - remainder, 0));
        }
    }
}

export function makeUstarArchive(entries) {
    const blocks = [];
    for (const entry of entries) {
        const name = entry.name;
        const typeflag = entry.typeflag || '0';
        const data = entry.content ? Buffer.from(entry.content) : Buffer.alloc(0);

        if (entry.paxPath) {
            const paxData = makePaxRecord('path', entry.paxPath);
            blocks.push(makeUstarHeader({ name: 'PaxHeader/entry', typeflag: 'x', size: paxData.length }));
            pushBlockPadded(blocks, paxData);
        }

        blocks.push(makeUstarHeader({
            name,
            typeflag,
            size: data.length,
            linkname: entry.linkname || '',
        }));
        pushBlockPadded(blocks, data);
    }
    blocks.push(Buffer.alloc(1024, 0));
    return zlib.gzipSync(Buffer.concat(blocks));
}
