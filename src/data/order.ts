// Fractional ordering keys for the `position` columns.
// A key is a short text; a new key can always be made between any two keys, so moving a page
// or block rewrites one row. Keys use only 0-9 A-Z a-z, which sort the same way in SQLite
// (byte order) and in JavaScript's < operator. NEVER compare keys with localeCompare.
//
// Shape of a key: an "integer" part whose first letter gives its length (a = 2 chars, b = 3 ...,
// Z = 2, Y = 3 ... for keys before the start), then an optional fraction that never ends in '0'.
// Appending at the end just counts the integer part up, so keys stay short.

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const ZERO = DIGITS[0];
const LAST = DIGITS[DIGITS.length - 1];
const SMALLEST_INTEGER = 'A' + ZERO.repeat(26);

function integerLength(head: string): number {
  if (head >= 'a' && head <= 'z') return head.charCodeAt(0) - 'a'.charCodeAt(0) + 2;
  if (head >= 'A' && head <= 'Z') return 'Z'.charCodeAt(0) - head.charCodeAt(0) + 2;
  throw new Error(`invalid order key head: ${head}`);
}

function integerPart(key: string): string {
  const len = integerLength(key[0] ?? '');
  if (len > key.length) throw new Error(`invalid order key: ${key}`);
  return key.slice(0, len);
}

export function isOrderKey(key: unknown): key is string {
  if (typeof key !== 'string' || key.length === 0) return false;
  for (const ch of key) if (!DIGITS.includes(ch)) return false;
  try {
    if (key === SMALLEST_INTEGER) return false;
    const int = integerPart(key);
    return !key.slice(int.length).endsWith(ZERO);
  } catch {
    return false;
  }
}

function assertKey(key: string): void {
  if (!isOrderKey(key)) throw new Error(`invalid order key: ${key}`);
}

// a < b as fractions; b null means "no upper bound". Neither ends in '0'.
function midpoint(a: string, b: string | null): string {
  if (b !== null && a >= b) throw new Error(`${a} >= ${b}`);
  if (b !== null) {
    let n = 0;
    while ((a[n] ?? ZERO) === b[n]) n += 1;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const digitA = a ? DIGITS.indexOf(a[0]) : 0;
  const digitB = b !== null ? DIGITS.indexOf(b[0]) : DIGITS.length;
  if (digitB - digitA > 1) return DIGITS[Math.round(0.5 * (digitA + digitB))];
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return DIGITS[digitA] + midpoint(a.slice(1), null);
}

function incrementInteger(x: string): string | null {
  const head = x[0];
  const digs = x.slice(1).split('');
  let carry = true;
  for (let i = digs.length - 1; carry && i >= 0; i -= 1) {
    const d = DIGITS.indexOf(digs[i]) + 1;
    if (d === DIGITS.length) {
      digs[i] = ZERO;
    } else {
      digs[i] = DIGITS[d];
      carry = false;
    }
  }
  if (!carry) return head + digs.join('');
  if (head === 'Z') return 'a' + ZERO;
  if (head === 'z') return null;
  const h = String.fromCharCode(head.charCodeAt(0) + 1);
  if (h > 'a') digs.push(ZERO);
  else digs.pop();
  return h + digs.join('');
}

function decrementInteger(x: string): string | null {
  const head = x[0];
  const digs = x.slice(1).split('');
  let borrow = true;
  for (let i = digs.length - 1; borrow && i >= 0; i -= 1) {
    const d = DIGITS.indexOf(digs[i]) - 1;
    if (d === -1) {
      digs[i] = LAST;
    } else {
      digs[i] = DIGITS[d];
      borrow = false;
    }
  }
  if (!borrow) return head + digs.join('');
  if (head === 'a') return 'Z' + LAST;
  if (head === 'A') return null;
  const h = String.fromCharCode(head.charCodeAt(0) - 1);
  if (h < 'Z') digs.push(LAST);
  else digs.pop();
  return h + digs.join('');
}

/**
 * A key that sorts after `a` and before `b`.
 * `a` null = before everything (put first); `b` null = after everything (put last).
 * Throws if a >= b or either key is malformed.
 */
export function keyBetween(a: string | null, b: string | null): string {
  if (a !== null) assertKey(a);
  if (b !== null) assertKey(b);
  if (a !== null && b !== null && a >= b) throw new Error(`order keys out of order: ${a} >= ${b}`);

  if (a === null) {
    if (b === null) return 'a' + ZERO;
    const ib = integerPart(b);
    const fb = b.slice(ib.length);
    if (ib === SMALLEST_INTEGER) return ib + midpoint('', fb);
    if (ib < b) return ib;
    const dec = decrementInteger(ib);
    if (dec === null) throw new Error('cannot make an earlier order key');
    return dec;
  }

  const ia = integerPart(a);
  const fa = a.slice(ia.length);
  if (b === null) {
    const inc = incrementInteger(ia);
    return inc === null ? ia + midpoint(fa, null) : inc;
  }

  const ib = integerPart(b);
  const fb = b.slice(ib.length);
  if (ia === ib) return ia + midpoint(fa, fb);
  const inc = incrementInteger(ia);
  if (inc === null) throw new Error('cannot make a later order key');
  if (inc < b) return inc;
  return ia + midpoint(fa, null);
}

/** `count` keys in order, all between a and b. */
export function keysBetween(a: string | null, b: string | null, count: number): string[] {
  const out: string[] = [];
  let prev = a;
  for (let i = 0; i < count; i += 1) {
    prev = keyBetween(prev, b);
    out.push(prev);
  }
  return out;
}

/** Sort comparison for keys; ties are broken by id, as the schema says (position, id). */
export function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
