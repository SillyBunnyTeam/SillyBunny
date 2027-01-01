import zlib from 'node:zlib';

function pngChunk(type, data) {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const typeBuffer = Buffer.from(type, 'ascii');
    const crc = zlib.crc32(Buffer.concat([typeBuffer, data]));
    const crcBuffer = Buffer.alloc(4);
    crcBuffer.writeUInt32BE(crc >>> 0, 0);
    return Buffer.concat([length, typeBuffer, data, crcBuffer]);
}

export function createMinimalPng(width, height, { extraChunks = [], idatPaddingBytes = 0 } = {}) {
    const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const chunks = [pngChunk('IHDR', ihdr)];

    if (idatPaddingBytes > 0) {
        chunks.push(pngChunk('IDAT', Buffer.alloc(idatPaddingBytes, 0x5a)));
    } else {
        const rowSize = 1 + width * 3;
        const raw = Buffer.alloc(rowSize * height);
        for (let y = 0; y < height; y++) {
            raw[y * rowSize] = 0;
            for (let x = 0; x < width; x++) {
                const offset = y * rowSize + 1 + x * 3;
                raw[offset] = 0x20;
                raw[offset + 1] = 0x60;
                raw[offset + 2] = 0xa0;
            }
        }
        chunks.push(pngChunk('IDAT', zlib.deflateSync(raw)));
    }

    for (const [chunkType, chunkData] of extraChunks) {
        chunks.push(pngChunk(chunkType, chunkData));
    }
    chunks.push(pngChunk('IEND', Buffer.alloc(0)));
    return Buffer.concat([signature, ...chunks]);
}
