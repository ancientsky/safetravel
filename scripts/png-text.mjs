// PNG text chunks (tEXt, Latin-1) for the exported posters: scripts/export-slides.mjs writes into every PNG what it
// shows, which version of the poster it was rendered from, how long a temporary measure applies and where the sources
// and licences list is (#63, #57), so a copy that was saved or printed elsewhere still says so. Deterministic: the same
// text gives the same bytes. Used by the exporter and tests/png-text.test.mjs.
import { crc32 } from 'node:zlib';

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}

/** png with tEXt chunks {keyword: text} inserted right after IHDR (existing tEXt chunks are dropped). Keywords are
 *  1-79 Latin-1 characters; text must be printable ASCII here (the poster text itself is not repeated). */
export function withText(png, fields) {
  if (!Buffer.isBuffer(png) || !png.subarray(0, 8).equals(SIG)) throw new Error('not a PNG');
  const parts = [SIG];
  let off = 8;
  let inserted = false;
  while (off < png.length) {
    const len = png.readUInt32BE(off);
    const type = png.toString('latin1', off + 4, off + 8);
    const end = off + 12 + len;
    if (type !== 'tEXt') parts.push(png.subarray(off, end));
    if (type === 'IHDR' && !inserted) {
      for (const [k, v] of Object.entries(fields)) {
        if (!/^[\x20-\x7e]{1,79}$/.test(k) || !/^[\x20-\x7e\n]*$/.test(v)) throw new Error(`tEXt ${k}: printable ASCII only`);
        parts.push(chunk('tEXt', Buffer.concat([Buffer.from(k, 'latin1'), Buffer.from([0]), Buffer.from(v, 'latin1')])));
      }
      inserted = true;
    }
    off = end;
  }
  return Buffer.concat(parts);
}

/** {keyword: text} of a PNG's tEXt chunks. */
export function readText(png) {
  const out = {};
  let off = 8;
  while (off + 8 <= png.length) {
    const len = png.readUInt32BE(off);
    const type = png.toString('latin1', off + 4, off + 8);
    if (type === 'tEXt') {
      const data = png.subarray(off + 8, off + 8 + len);
      const z = data.indexOf(0);
      out[data.toString('latin1', 0, z)] = data.toString('latin1', z + 1);
    }
    off += 12 + len;
  }
  return out;
}
