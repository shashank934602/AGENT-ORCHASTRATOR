// Incremental JSONL reader. Never consumes a partial trailing line, detects
// truncation and file replacement (inode or head-hash change).
// Chunked-read approach inspired by doctly/switchboard jsonl-scan.js (MIT).
import fs from 'node:fs';
import crypto from 'node:crypto';

export interface Cursor {
  ino: number;
  headHash: string;
  offset: number;
}

export interface TailResult {
  lines: string[];
  cursor: Cursor;
  reset: boolean; // true when the file was rotated/truncated and read from 0
}

const CHUNK = 1 << 20; // 1 MiB
const HEAD = 4096;

export function headHash(fd: number, size: number): string {
  const n = Math.min(HEAD, size);
  const buf = Buffer.alloc(n);
  if (n > 0) fs.readSync(fd, buf, 0, n, 0);
  return crypto.createHash('sha1').update(buf).digest('hex');
}

/**
 * Read all complete lines after `prev.offset`. `maxBytes` bounds one call so a
 * huge transcript is processed in slices (call again while `more` is true).
 */
export function readNewLines(file: string, prev: Cursor | null, maxBytes = 64 * CHUNK): TailResult & { more: boolean } {
  const fd = fs.openSync(file, 'r');
  try {
    const st = fs.fstatSync(fd);
    let offset = prev?.offset ?? 0;
    let reset = false;
    const hh = headHash(fd, st.size);
    if (prev) {
      const replaced = prev.ino !== st.ino || st.size < prev.offset;
      // Head hash only comparable once the file has grown past HEAD both times.
      const headChanged = prev.offset >= HEAD && st.size >= HEAD && prev.headHash !== hh;
      if (replaced || headChanged) {
        offset = 0;
        reset = true;
      }
    }
    const lines: string[] = [];
    const end = Math.min(st.size, offset + maxBytes);
    let pos = offset;
    let carry: Buffer = Buffer.alloc(0);
    let consumed = offset;
    while (pos < end) {
      const len = Math.min(CHUNK, end - pos);
      const buf = Buffer.alloc(len);
      const n = fs.readSync(fd, buf, 0, len, pos);
      if (n <= 0) break;
      pos += n;
      const data = carry.length ? Buffer.concat([carry, buf.subarray(0, n)]) : buf.subarray(0, n);
      let start = 0;
      let nl = data.indexOf(10, start);
      while (nl !== -1) {
        lines.push(data.subarray(start, nl).toString('utf8'));
        start = nl + 1;
        nl = data.indexOf(10, start);
      }
      carry = Buffer.from(data.subarray(start));
      consumed = pos - carry.length;
    }
    return {
      lines,
      cursor: { ino: st.ino, headHash: hh, offset: consumed },
      reset,
      more: end < st.size && consumed < st.size,
    };
  } finally {
    fs.closeSync(fd);
  }
}
