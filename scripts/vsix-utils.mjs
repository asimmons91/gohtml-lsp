import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

function readUInt16(buffer, offset) {
  return buffer.readUInt16LE(offset);
}

function readUInt32(buffer, offset) {
  return buffer.readUInt32LE(offset);
}

export function listZipEntries(file) {
  const buffer = fs.readFileSync(file);
  const min = Math.max(0, buffer.length - 65557);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= min; i--) {
    if (buffer.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error(`not a zip/vsix file (missing end of central directory): ${file}`);
  const totalEntries = readUInt16(buffer, eocd + 10);
  const centralSize = readUInt32(buffer, eocd + 12);
  const centralOffset = readUInt32(buffer, eocd + 16);
  if (centralOffset + centralSize > buffer.length) throw new Error(`invalid zip central directory in ${file}`);
  const entries = [];
  let cursor = centralOffset;
  for (let index = 0; index < totalEntries; index++) {
    if (cursor + 46 > buffer.length || readUInt32(buffer, cursor) !== CENTRAL_SIG) {
      throw new Error(`malformed central directory entry ${index} in ${file}`);
    }
    const versionMadeBy = readUInt16(buffer, cursor + 4);
    const flags = readUInt16(buffer, cursor + 8);
    const method = readUInt16(buffer, cursor + 10);
    const crc32 = readUInt32(buffer, cursor + 16);
    const compressedSize = readUInt32(buffer, cursor + 20);
    const uncompressedSize = readUInt32(buffer, cursor + 24);
    const nameLength = readUInt16(buffer, cursor + 28);
    const extraLength = readUInt16(buffer, cursor + 30);
    const commentLength = readUInt16(buffer, cursor + 32);
    const externalAttributes = readUInt32(buffer, cursor + 38);
    const localHeaderOffset = readUInt32(buffer, cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString(flags & 0x800 ? 'utf8' : 'latin1');
    const host = versionMadeBy >> 8;
    const mode = host === 3 ? (externalAttributes >>> 16) & 0o7777 : 0;
    entries.push({
      name,
      method,
      crc32,
      compressedSize,
      uncompressedSize,
      mode,
      localHeaderOffset,
    });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

export function readZipEntry(file, entryOrName, zipBuffer) {
  const buffer = zipBuffer ?? fs.readFileSync(file);
  const entry = typeof entryOrName === 'string'
    ? listZipEntries(file).find((candidate) => candidate.name === entryOrName)
    : entryOrName;
  if (!entry) {
    const name = typeof entryOrName === 'string' ? entryOrName : entryOrName?.name;
    throw new Error(`zip entry not found in ${file}: ${String(name)}`);
  }
  const offset = entry.localHeaderOffset;
  if (offset + 30 > buffer.length || readUInt32(buffer, offset) !== LOCAL_SIG) {
    throw new Error(`malformed local header for ${entry.name} in ${file}`);
  }
  const nameLength = readUInt16(buffer, offset + 26);
  const extraLength = readUInt16(buffer, offset + 28);
  const dataStart = offset + 30 + nameLength + extraLength;
  const compressed = buffer.subarray(dataStart, dataStart + entry.compressedSize);
  let data;
  if (entry.method === 0) data = Buffer.from(compressed);
  else if (entry.method === 8) data = zlib.inflateRawSync(compressed);
  else throw new Error(`unsupported zip compression method ${entry.method} for ${entry.name}`);
  if (data.length !== entry.uncompressedSize) {
    throw new Error(`zip entry size mismatch for ${entry.name} in ${file}: expected ${entry.uncompressedSize}, got ${data.length}`);
  }
  if (typeof zlib.crc32 === 'function') {
    const actualCrc = zlib.crc32(data) >>> 0;
    if (actualCrc !== entry.crc32) throw new Error(`zip entry CRC mismatch for ${entry.name} in ${file}`);
  }
  return data;
}

export function extractZip(file, destDir) {
  const buffer = fs.readFileSync(file);
  const entries = listZipEntries(file);
  const root = path.resolve(destDir);
  fs.mkdirSync(root, { recursive: true });
  for (const entry of entries) {
    const normalized = entry.name.replace(/\\/g, '/');
    if (normalized.startsWith('/') || normalized.split('/').some((part) => part === '..' || part === '')) {
      if (normalized.endsWith('/')) continue;
      throw new Error(`unsafe zip entry path in ${file}: ${entry.name}`);
    }
    const destination = path.resolve(root, ...normalized.split('/'));
    if (destination !== root && !destination.startsWith(`${root}${path.sep}`)) {
      throw new Error(`unsafe zip entry path in ${file}: ${entry.name}`);
    }
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    if (normalized.endsWith('/')) continue;
    const data = readZipEntry(file, entry, buffer);
    fs.writeFileSync(destination, data);
    if (entry.mode && process.platform !== 'win32') {
      try {
        fs.chmodSync(destination, entry.mode & 0o777);
      } catch {
        // best effort mode restoration
      }
    }
  }
  return entries;
}

export function findEntry(entries, predicate) {
  return entries.find((entry) => predicate(entry.name));
}
