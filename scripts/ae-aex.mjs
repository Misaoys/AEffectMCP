import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

function peMetadata(data) {
  const u16 = at => data.readUInt16LE(at);
  const u32 = at => data.readUInt32LE(at);
  const pe = u32(0x3c);
  if (u16(0) !== 0x5a4d || u32(pe) !== 0x00004550) throw new Error('File does not contain a Windows PE image');
  const optional = pe + 24, optionalSize = u16(pe + 20);
  const magic = u16(optional), machine = u16(pe + 4);
  const dirOffset = magic === 0x20b ? 112 : magic === 0x10b ? 96 : 0;
  if (!dirOffset || optionalSize < dirOffset + 24 || u32(optional + dirOffset - 4) < 3) {
    throw new Error('Windows PE header lacks the required data directories');
  }
  const sections = Array.from({ length: u16(pe + 6) }, (_, i) => {
    const at = optional + optionalSize + i * 40;
    return { virtual: u32(at + 12), size: u32(at + 16), raw: u32(at + 20) };
  });
  function fileOffset(rva, length = 1) {
    const section = sections.find(s => rva >= s.virtual && rva - s.virtual + length <= s.size);
    if (!section) throw new Error('PE data directory points outside the file-backed sections');
    const offset = section.raw + rva - section.virtual;
    if (offset + length > data.length) throw new Error('PE data directory is truncated');
    return offset;
  }
  const resourceRva = u32(optional + dirOffset + 16);
  const resourceSize = u32(optional + dirOffset + 20);
  const piPLResourceNames = [];
  if (resourceRva && resourceSize >= 16) {
    const at = fileOffset(resourceRva, resourceSize);
    const names = u16(at + 12);
    if (16 + names * 8 > resourceSize) throw new Error('PE resource table is truncated');
    for (let i = 0; i < names; i++) {
      const relative = u32(at + 16 + i * 8) & 0x7fffffff;
      if (relative + 2 > resourceSize) throw new Error('Invalid PE resource name offset');
      const bytes = u16(at + relative) * 2;
      if (relative + 2 + bytes > resourceSize) throw new Error('Truncated PE resource name');
      const name = data.toString('utf16le', at + relative + 2, at + relative + 2 + bytes);
      if (name.toUpperCase() === 'PIPL') piPLResourceNames.push(name);
    }
  }
  const exports = [];
  const exportRva = u32(optional + dirOffset);
  if (exportRva) {
    const at = fileOffset(exportRva, 40);
    const count = u32(at + 24);
    if (count > 65_536) throw new Error('PE export name table exceeds inspection limit');
    const table = count ? fileOffset(u32(at + 32), count * 4) : 0;
    for (let i = 0; i < count; i++) {
      const nameOffset = fileOffset(u32(table + i * 4));
      const end = data.indexOf(0, nameOffset);
      if (end < nameOffset || end - nameOffset > 512) throw new Error('Invalid PE export name');
      exports.push(data.toString('ascii', nameOffset, end));
    }
  }
  return {
    format: 'PE', architecture: ({ 0x14c: 'x86', 0x8664: 'x64', 0xaa64: 'arm64' })[machine] || 'unknown',
    machine, piPLResourcePresent: piPLResourceNames.length > 0, exports
  };
}

async function inspect(file) {
  if (!path.isAbsolute(file) || !/\.aex$/i.test(file)) throw new Error('Plug-in path must be an absolute Windows .aex path');
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size < 64 || stat.size > 256 * 1024 * 1024) throw new Error('Unsupported AEX file size');
  const data = await fs.readFile(file);
  return { path: path.normalize(file), bytes: data.length, sha256: createHash('sha256').update(data).digest('hex'), ...peMetadata(data) };
}

export async function inspectAex({ binaryPath, installedPath }) {
  const [binary, installed] = await Promise.all([inspect(binaryPath), installedPath ? inspect(installedPath) : null]);
  return { binary, installed, installedBytesMatch: installed ? binary.sha256 === installed.sha256 : null, evidenceLevel: installed ? 'installed' : 'binary' };
}
