// Encryption of everything that goes to Google Drive: AES-256-GCM with a key derived from the
// user's passphrase by scrypt. Pure Node, streamed (no whole-file buffers), unit tested.
//
// Every encrypted object starts with a header, so any one object plus the passphrase is enough to
// rebuild the key on a new PC:
//
//   "ATUWAE1\0" (8) | key id (16) | salt (16) | log2 N, r, p (3) | IV (12) | ciphertext | GCM tag (16)
//
// The header is the GCM additional data: a changed header byte fails the tag check like a changed
// ciphertext byte. Decrypted output is written to a file the caller treats as untrusted until the
// pipeline has finished, which is when the tag has been checked.
import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt as scryptCallback } from 'node:crypto';
import type { DecipherGCM } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { Transform } from 'node:stream';
import type { TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';

export const MAGIC = Buffer.from('ATUWAE1\0', 'latin1');
const ID_LEN = 16;
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;
export const HEADER_LEN = MAGIC.length + ID_LEN + SALT_LEN + 3 + IV_LEN;
/** scrypt cost: N = 2^17, r = 8, p = 1 (about 128 MB of memory and a third of a second, once per passphrase). */
export const DEFAULT_LOG_N = 17;
export const MIN_PASSPHRASE = 8;

/** The text the key-check object holds; decrypting it proves the passphrase. */
export const CHECK_TEXT = 'atuwa-key-check-v1';

export interface KeyParams {
  /** 32 hex characters: tells one passphrase's objects from another's. */
  keyId: string;
  /** base64 */
  salt: string;
  logN: number;
  r: number;
  p: number;
}
/** A derived key with the parameters that made it. Kept sealed on disk, never in plain text. */
export interface BackupKey extends KeyParams {
  /** base64, 32 bytes */
  key: string;
}

export type CryptoErrorCode = 'damaged' | 'wrong-key' | 'wrong-passphrase';
export class CryptoError extends Error {
  code: CryptoErrorCode;
  constructor(code: CryptoErrorCode, message: string) {
    super(message);
    this.name = 'CryptoError';
    this.code = code;
  }
}

const damaged = (): CryptoError => new CryptoError('damaged', 'The encrypted copy is damaged or was changed.');

function scrypt(passphrase: string, salt: Buffer, logN: number, r: number, p: number): Promise<Buffer> {
  const N = 2 ** logN;
  return new Promise((resolve, reject) => {
    // async: runs on the thread pool, so the window never freezes while the key is made
    scryptCallback(passphrase.normalize('NFC'), salt, 32, { N, r, p, maxmem: 256 * N * r + 4 * 1024 * 1024 }, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
}

function checkParams(logN: number, r: number, p: number): void {
  // bounds on what a header may ask for, so a changed header cannot make the app use gigabytes
  if (!(logN >= 10 && logN <= 20 && r >= 1 && r <= 16 && p >= 1 && p <= 4)) throw damaged();
}

/** A new key for a new passphrase (new salt, new key id). */
export async function newKey(passphrase: string, logN = DEFAULT_LOG_N): Promise<BackupKey> {
  const salt = randomBytes(SALT_LEN);
  const params = { keyId: randomBytes(ID_LEN).toString('hex'), salt: salt.toString('base64'), logN, r: 8, p: 1 };
  const key = await scrypt(passphrase, salt, params.logN, params.r, params.p);
  return { ...params, key: key.toString('base64') };
}

/** Derives the key again from the passphrase and the parameters in an object's header. */
export async function keyFromHeader(passphrase: string, data: Buffer): Promise<BackupKey> {
  const h = parseHeader(data);
  const key = await scrypt(passphrase, Buffer.from(h.salt, 'base64'), h.logN, h.r, h.p);
  return { keyId: h.keyId, salt: h.salt, logN: h.logN, r: h.r, p: h.p, key: key.toString('base64') };
}

export function makeHeader(k: KeyParams, iv: Buffer): Buffer {
  return Buffer.concat([MAGIC, Buffer.from(k.keyId, 'hex'), Buffer.from(k.salt, 'base64'), Buffer.from([k.logN, k.r, k.p]), iv]);
}

export function parseHeader(data: Buffer): KeyParams & { iv: Buffer } {
  if (data.length < HEADER_LEN || !data.subarray(0, MAGIC.length).equals(MAGIC)) throw damaged();
  let at = MAGIC.length;
  const keyId = data.subarray(at, (at += ID_LEN)).toString('hex');
  const salt = data.subarray(at, (at += SALT_LEN)).toString('base64');
  const logN = data[at++]!;
  const r = data[at++]!;
  const p = data[at++]!;
  checkParams(logN, r, p);
  const iv = Buffer.from(data.subarray(at, at + IV_LEN));
  return { keyId, salt, logN, r, p, iv };
}

function keyBytes(k: BackupKey): Buffer {
  const b = Buffer.from(k.key, 'base64');
  if (b.length !== 32) throw new CryptoError('wrong-key', 'The stored backup key is not usable.');
  return b;
}

/** A stream that encrypts what passes through it: header first, tag last. */
export function encryptStream(k: BackupKey): Transform {
  const iv = randomBytes(IV_LEN);
  const head = makeHeader(k, iv);
  const cipher = createCipheriv('aes-256-gcm', keyBytes(k), iv);
  cipher.setAAD(head);
  let started = false;
  return new Transform({
    transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback) {
      if (!started) {
        this.push(head);
        started = true;
      }
      cb(null, cipher.update(chunk));
    },
    flush(cb: TransformCallback) {
      if (!started) this.push(head);
      const last = cipher.final();
      if (last.length > 0) this.push(last);
      this.push(cipher.getAuthTag());
      cb();
    },
  });
}

/**
 * A stream that decrypts. It holds back the last 16 bytes (the tag) and checks them at the end:
 * until the stream has finished without an error, what it wrote must not be trusted.
 */
export function decryptStream(k: BackupKey): Transform {
  let pending: Buffer = Buffer.alloc(0);
  let decipher: DecipherGCM | null = null;
  return new Transform({
    transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback) {
      try {
        pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
        if (decipher === null) {
          if (pending.length < HEADER_LEN) {
            cb();
            return;
          }
          const head = pending.subarray(0, HEADER_LEN);
          const h = parseHeader(head);
          if (h.keyId !== k.keyId) throw new CryptoError('wrong-key', 'This copy was encrypted with another passphrase.');
          decipher = createDecipheriv('aes-256-gcm', keyBytes(k), h.iv);
          decipher.setAAD(head);
          pending = pending.subarray(HEADER_LEN);
        }
        if (pending.length > TAG_LEN) {
          const out = decipher.update(pending.subarray(0, pending.length - TAG_LEN));
          pending = Buffer.from(pending.subarray(pending.length - TAG_LEN));
          cb(null, out);
        } else cb();
      } catch (err) {
        cb(err instanceof CryptoError ? err : damaged());
      }
    },
    flush(cb: TransformCallback) {
      try {
        if (decipher === null || pending.length !== TAG_LEN) throw damaged();
        decipher.setAuthTag(pending);
        const last = decipher.final(); // throws when the tag does not match
        if (last.length > 0) this.push(last);
        cb();
      } catch (err) {
        cb(err instanceof CryptoError ? err : damaged());
      }
    },
  });
}

/** Passes bytes through and keeps a SHA-256 of them. */
function hashTap(): { stream: Transform; digest: () => string; bytes: () => number } {
  const hash = createHash('sha256');
  let n = 0;
  const stream = new Transform({
    transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback) {
      hash.update(chunk);
      n += chunk.length;
      cb(null, chunk);
    },
  });
  return { stream, digest: () => hash.digest('hex'), bytes: () => n };
}

/** Encrypts a file into another (optionally gzipped first). Answers the SHA-256 of the plain source. */
export async function encryptFile(src: string, dest: string, k: BackupKey, opts: { gzip: boolean }): Promise<{ sha256: string; plainBytes: number }> {
  const tap = hashTap();
  if (opts.gzip) await pipeline(createReadStream(src), tap.stream, createGzip(), encryptStream(k), createWriteStream(dest));
  else await pipeline(createReadStream(src), tap.stream, encryptStream(k), createWriteStream(dest));
  return { sha256: tap.digest(), plainBytes: tap.bytes() };
}

/**
 * Decrypts a file into another (optionally gunzipped after). Answers the SHA-256 of the plain output.
 * Any damage (tag, header, gzip) comes back as CryptoError 'damaged'; the caller deletes `dest`.
 */
export async function decryptFile(src: string, dest: string, k: BackupKey, opts: { gunzip: boolean }): Promise<{ sha256: string }> {
  const tap = hashTap();
  try {
    if (opts.gunzip) await pipeline(createReadStream(src), decryptStream(k), createGunzip(), tap.stream, createWriteStream(dest));
    else await pipeline(createReadStream(src), decryptStream(k), tap.stream, createWriteStream(dest));
  } catch (err) {
    if (err instanceof CryptoError) throw err;
    const code = (err as { code?: unknown } | null)?.code;
    if (typeof code === 'string' && code.startsWith('Z_')) throw damaged();
    throw err;
  }
  return { sha256: tap.digest() };
}

/** Small in-memory encrypt, for the key-check object. */
export function encryptBuffer(k: BackupKey, plain: Buffer): Buffer {
  const iv = randomBytes(IV_LEN);
  const head = makeHeader(k, iv);
  const cipher = createCipheriv('aes-256-gcm', keyBytes(k), iv);
  cipher.setAAD(head);
  return Buffer.concat([head, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

export function decryptBuffer(k: BackupKey, data: Buffer): Buffer {
  const h = parseHeader(data);
  if (h.keyId !== k.keyId) throw new CryptoError('wrong-key', 'This copy was encrypted with another passphrase.');
  if (data.length < HEADER_LEN + TAG_LEN) throw damaged();
  try {
    const decipher = createDecipheriv('aes-256-gcm', keyBytes(k), h.iv);
    decipher.setAAD(data.subarray(0, HEADER_LEN));
    decipher.setAuthTag(data.subarray(data.length - TAG_LEN));
    return Buffer.concat([decipher.update(data.subarray(HEADER_LEN, data.length - TAG_LEN)), decipher.final()]);
  } catch {
    throw damaged();
  }
}

/** Opens the key-check object with a passphrase: the key when it is right, CryptoError when not. */
export async function unlockWith(passphrase: string, check: Buffer): Promise<BackupKey> {
  const k = await keyFromHeader(passphrase, check);
  let plain: Buffer;
  try {
    plain = decryptBuffer(k, check);
  } catch {
    throw new CryptoError('wrong-passphrase', 'That passphrase does not open the backups in this Google Drive.');
  }
  if (plain.toString('utf8') !== CHECK_TEXT) throw new CryptoError('wrong-passphrase', 'That passphrase does not open the backups in this Google Drive.');
  return k;
}
