import { deflateSync, inflateSync } from 'node:zlib';

// IDP1: new signed installer = ranges of installed EXE interleaved with literals.
// Each command stores an offset (0xffffffff for literals) and length as u32 LE.
const MAGIC = 0x31504449, LITERAL = 0xffffffff, BLOCK = 2048;
function header(a, b) {
  const buffer = Buffer.alloc(8);
  buffer.writeUInt32LE(a);
  buffer.writeUInt32LE(b, 4);
  return buffer;
}

export function createDelta(base, target) {
  const index = new Map();
  const key = (bytes, pos) => bytes.readUInt32LE(pos) ^ Math.imul(bytes.readUInt32LE(pos + 8), 31);
  for (let offset = 0; offset + BLOCK <= base.length; offset += BLOCK) {
    const hash = key(base, offset);
    if (hash && !index.has(hash)) index.set(hash, offset);
  }
  const chunks = [header(MAGIC, target.length)];
  let pos = 0, written = 0;
  function literal(end) {
    if (end > written) chunks.push(header(LITERAL, end - written), target.subarray(written, end));
  }
  while (pos + BLOCK <= target.length) {
    let offset = index.get(key(target, pos));
    if (offset === undefined || !base.subarray(offset, offset + BLOCK).equals(target.subarray(pos, pos + BLOCK))) {
      pos++;
      continue;
    }
    let end = pos + BLOCK;
    while (pos > written && offset > 0 && target[pos - 1] === base[offset - 1]) { pos--; offset--; }
    while (end < target.length && base[offset + end - pos] === target[end]) end++;
    literal(pos);
    chunks.push(header(offset, end - pos));
    written = pos = end;
  }
  literal(target.length);
  const patch = deflateSync(Buffer.concat(chunks), { level: 9 });
  if (!reconstruct(base, patch).equals(target)) throw new Error('Delta round-trip mismatch');
  return patch;
}

export function reconstruct(base, patch) {
  const data = inflateSync(patch, { maxOutputLength: 130 * 1024 * 1024 });
  if (data.readUInt32LE(0) !== MAGIC) throw new Error('Unknown patch format');
  const parts = [];
  let total = 0;
  for (let pos = 8; pos < data.length;) {
    const offset = data.readUInt32LE(pos), length = data.readUInt32LE(pos + 4);
    pos += 8;
    const part = offset === LITERAL ? data.subarray(pos, pos + length) : base.subarray(offset, offset + length);
    if (offset === LITERAL) pos += length;
    total += length;
    if (!length || part.length !== length || total > data.readUInt32LE(4)) throw new Error('Invalid patch range');
    parts.push(part);
  }
  if (total !== data.readUInt32LE(4)) throw new Error('Incomplete patch');
  return Buffer.concat(parts);
}
