// For tests only.
import { crc32, deflateRawSync } from 'node:zlib';

/** A zip with these files, written by hand so that bad names can be put in too. */
export function zip(files: Record<string, string | Buffer>, opts: { lie?: boolean; unmarked?: boolean; latin?: boolean } = {}): Buffer {
  const parts: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  for (const [name, data] of Object.entries(files)) {
    const raw = Buffer.from(data as string);
    const packed = deflateRawSync(raw);
    const n = Buffer.from(name, opts.latin ? 'latin1' : 'utf8');
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(opts.unmarked || opts.latin ? 0 : 0x800, 6);
    h.writeUInt16LE(8, 8);
    h.writeUInt32LE(crc32(raw), 14);
    h.writeUInt32LE(packed.length, 18);
    h.writeUInt32LE(opts.lie ? 5 : raw.length, 22);
    h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    h.copy(c, 6, 4, 30);
    c.writeUInt32LE(at, 42);
    parts.push(h, n, packed);
    list.push(c, n);
    at += 30 + n.length + packed.length;
  }
  const dir = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(list.length / 2, 8);
  end.writeUInt16LE(list.length / 2, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, dir, end]);
}
