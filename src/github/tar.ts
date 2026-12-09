// Reads a gzipped tar archive (GitHub's repository tarball) into memory, keeping only wanted files.
// Takes: the .tar.gz bytes and a filter on repo-relative paths. Returns: path -> file bytes; for a
// symlink, the link target (which is what git stores as its blob). No file is written to disk.
import { gunzipSync } from 'node:zlib';

export type TarEntry = { kind: 'file' | 'symlink'; data: Buffer };

const BLOCK = 512;

/**
 * Handles ustar names (with the prefix field), pax extended headers (`path`, `linkpath`, `size`)
 * and GNU long names, which is what `git archive` writes. GitHub puts every file under one top
 * folder (`owner-repo-sha/`), which is removed.
 */
export function readTarGz(archive: Buffer, wanted: (path: string) => boolean, maxUnpackedBytes: number): Map<string, TarEntry> {
  return readTar(gunzipSync(archive, { maxOutputLength: maxUnpackedBytes }), wanted);
}

/** The same, for an archive already unzipped (the App unzips asynchronously, off the main thread). */
export function readTar(tar: Buffer, wanted: (path: string) => boolean): Map<string, TarEntry> {
  const result = new Map<string, TarEntry>();
  let offset = 0;
  let pax: Record<string, string> = {};
  let longName: string | undefined;
  let longLink: string | undefined;
  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (header.every((byte) => byte === 0)) break; // end of archive
    const type = String.fromCharCode(header[156]!);
    const size = pax.size !== undefined ? Number(pax.size) : sizeOf(header.subarray(124, 136));
    // A negative or non-numeric size would move `offset` backwards or nowhere: an endless loop.
    if (!Number.isSafeInteger(size) || size < 0) throw new Error(`invalid tar entry size: ${String(pax.size ?? size)}`);
    const dataStart = offset + BLOCK;
    const data = tar.subarray(dataStart, dataStart + size);
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;

    if (type === 'x') { pax = parsePax(data); continue; }
    if (type === 'g') continue; // global header: GitHub's holds the commit id
    if (type === 'L') { longName = cString(data); continue; }
    if (type === 'K') { longLink = cString(data); continue; }

    const name = pax.path ?? longName ?? ustarName(header);
    const link = pax.linkpath ?? longLink ?? cString(header.subarray(157, 257));
    pax = {};
    longName = undefined;
    longLink = undefined;
    const path = withoutTopFolder(name);
    if (path === undefined || !wanted(path)) continue;
    if (type === '0' || type === '\0' || type === '7') result.set(path, { kind: 'file', data: Buffer.from(data) });
    else if (type === '2') result.set(path, { kind: 'symlink', data: Buffer.from(link) });
  }
  return result;
}

function ustarName(header: Buffer): string {
  const name = cString(header.subarray(0, 100));
  const isUstar = header.subarray(257, 262).toString('latin1') === 'ustar';
  const prefix = isUstar ? cString(header.subarray(345, 500)) : '';
  return prefix === '' ? name : `${prefix}/${name}`;
}

/** Octal, or base-256 (high bit set) for sizes over 8 GB. */
function sizeOf(field: Buffer): number {
  if ((field[0]! & 0x80) !== 0) {
    let value = 0;
    for (let i = 1; i < field.length; i++) value = value * 256 + field[i]!;
    return value;
  }
  const text = cString(field).trim();
  return text === '' ? 0 : parseInt(text, 8);
}

/** Records are "<length> <key>=<value>\n", the length counting the whole record. */
function parsePax(data: Buffer): Record<string, string> {
  const records: Record<string, string> = {};
  let offset = 0;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space === -1) break;
    const length = Number(data.subarray(offset, space).toString('latin1'));
    if (!Number.isFinite(length) || length <= 0) break;
    const record = data.subarray(space + 1, offset + length - 1).toString('utf8');
    const equals = record.indexOf('=');
    if (equals > 0) records[record.slice(0, equals)] = record.slice(equals + 1);
    offset += length;
  }
  return records;
}

function cString(field: Buffer): string {
  const end = field.indexOf(0);
  return field.subarray(0, end === -1 ? field.length : end).toString('utf8');
}

/** "owner-repo-sha/src/a.ts" -> "src/a.ts"; the top folder itself -> undefined. */
function withoutTopFolder(name: string): string | undefined {
  const slash = name.indexOf('/');
  if (slash === -1) return undefined;
  const rest = name.slice(slash + 1).replace(/\/$/, '');
  return rest === '' ? undefined : rest;
}
