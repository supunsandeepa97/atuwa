// Pure helpers for stored media and web bookmarks: file types, what the notesfile:// address may
// serve, byte ranges for the players, web address checks and reading a page's preview fields.
// No electron import, so the unit tests load it on plain Node.

/** Largest file the window may hand over (pasted or dropped bytes) or pick. */
export const MAX_IMPORT_BYTES = 200 * 1024 * 1024;
/** Largest page read for a bookmark preview, and largest preview picture kept. */
export const MAX_PREVIEW_HTML_BYTES = 512 * 1024;
export const MAX_PREVIEW_IMAGE_BYTES = 2 * 1024 * 1024;
export const PREVIEW_TIMEOUT_MS = 5000;

export type MediaKind = 'image' | 'video' | 'audio' | 'pdf' | 'file';

/** File ending -> type stored for it. The window's own idea of the type is never used. */
const BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.opus': 'audio/ogg',
  '.pdf': 'application/pdf',
};

/** What the notesfile:// address may serve to the window: pictures, sound and video only. Never HTML, SVG or scripts. */
export const SERVABLE = new Set([
  'image/png', 'image/jpeg', 'image/gif', 'image/webp',
  'video/mp4', 'video/webm', 'video/ogg',
  'audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/mp4', 'audio/aac', 'audio/flac',
]);

export function extOf(name: string): string {
  const m = /(\.[A-Za-z0-9]{1,8})$/.exec(name);
  return m ? m[1]!.toLowerCase() : '';
}

export function mimeForName(name: string): string {
  return BY_EXT[extOf(name)] ?? 'application/octet-stream';
}

export function kindOfMime(mime: string): MediaKind {
  if (mime === 'application/pdf') return 'pdf';
  if (!SERVABLE.has(mime)) return 'file';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  return 'audio';
}

/** The picture type the bytes really are (by their first bytes), or null. */
export function sniffImage(bytes: Uint8Array): string | null {
  const b = bytes;
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif';
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return null;
}

/**
 * The type to store for an imported file: by its ending, and a picture only when its bytes are
 * that picture (a renamed file is kept as a plain file, never served as a picture).
 */
export function storedMime(name: string, bytes: Uint8Array): string {
  const byName = mimeForName(name);
  if (byName.startsWith('image/')) return sniffImage(bytes) === byName ? byName : 'application/octet-stream';
  return byName;
}

/** Endings that would run a program if opened with the system's default app. */
const RISKY = new Set([
  '.exe', '.com', '.bat', '.cmd', '.msi', '.msp', '.msc', '.scr', '.pif', '.cpl', '.lnk', '.url', '.hta', '.js', '.jse',
  '.vbs', '.vbe', '.wsf', '.wsh', '.ps1', '.psm1', '.reg', '.jar', '.appref-ms', '.application', '.gadget', '.inf', '.sct',
  '.dll', '.sys', '.chm', '.html', '.htm', '.svg', '.xht', '.xhtml', '.mht', '.mhtml', '.library-ms', '.settingcontent-ms', '.diagcab',
  '.py', '.pyw', '.pyz', '.pyc', '.rb', '.pl', '.php', '.sh', '.vb', '.ws', '.wsc', '.ps1xml', '.psd1', '.cdxml', '.xbap', '.scf', '.jnlp',
  '.msix', '.msixbundle', '.appx', '.appxbundle', '.iso', '.img', '.vhd', '.vhdx', '.cab', '.ocx', '.drv', '.job', '.search-ms', '.website',
  '.rdp', '.xll', '.xla', '.xlam', '.wll', '.ppam', '.ppa', '.docm', '.dotm', '.xlsm', '.xltm', '.xlsb', '.pptm', '.potm', '.ppsm', '.sldm', '.slk', '.iqy', '.oqy',
  '.dqy', '.rqy', '.odc', '.theme', '.themepack', '.deskthemepack', '.wsb', '.pyzw', '.pyx', '.msu', '.vsix', '.ppkg', '.mst', '.ade', '.adp', '.mde', '.accde',
  '.mdb', '.accdb', '.shb', '.shs', '.grp', '.prf', '.crt', '.cer', '.der', '.p7b', '.pfx', '.one', '.onepkg', '.wim', '.desklink', '.mapimail', '.csh', '.ksh', '.zsh', '.fish', '.bash', '.appinstaller', '.air', '.xpi', '.crx',
  // macOS and Linux
  '.app', '.command', '.tool', '.terminal', '.pkg', '.mpkg', '.dmg', '.sparsebundle', '.workflow', '.action', '.scpt', '.scptd', '.applescript', '.prefpane',
  '.mobileconfig', '.webloc', '.inetloc', '.fileloc', '.desktop', '.appimage', '.deb', '.rpm', '.run', '.flatpakref', '.flatpak', '.snap', '.so', '.dylib',
]);

export function isRiskyToOpen(name: string): boolean {
  // Windows ignores dots and spaces at the end of a name, so "x.exe." runs as "x.exe".
  // The ending is everything after the last dot (endings such as ".appref-ms" hold a hyphen).
  const clean = name.replace(/[. ]+$/, '');
  const dot = clean.lastIndexOf('.');
  if (dot < 0) return false;
  return RISKY.has(clean.slice(dot).toLowerCase());
}

/** A file name that is safe as the suggested name in a save dialog (never a path). */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const clean = base.replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/^\.+/, '').trim();
  return clean === '' ? 'file' : clean.slice(0, 180);
}

/** A byte range asked for with a Range header, clamped to the file; null when absent or not satisfiable. */
export function parseRange(header: string | null, size: number): { start: number; end: number } | null | 'bad' {
  if (header === null || header === '') return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return 'bad';
  let start: number;
  let end: number;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (suffix === 0) return 'bad';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return 'bad';
  return { start, end };
}

/** The address when it is a plain http or https web address, else null. */
export function webUrl(text: unknown): URL | null {
  if (typeof text !== 'string' || text.length > 4000) return null;
  try {
    const u = new URL(text.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : null;
  } catch {
    return null;
  }
}

/** A mail link with one plain address: no subject, body or second address smuggled in. */
export function isPlainMail(text: unknown): text is string {
  return typeof text === 'string' && text.length <= 400 && /^mailto:[^\s?&@,]+@[^\s?&@,]+$/i.test(text);
}

/** Makes a typed link usable: "example.com" becomes "https://example.com". */
export function normaliseTypedUrl(text: string): string {
  const s = text.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return s;
  return `https://${s}`;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Math.min(Number(n), 0x10ffff)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(Math.min(parseInt(n, 16), 0x10ffff)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function clean(s: string | undefined, max: number): string {
  if (s === undefined) return '';
  return decodeEntities(s).replace(/\s+/g, ' ').trim().slice(0, max);
}

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? (m[2] ?? m[3] ?? m[4]) : undefined;
}

/** Title, description and picture address of a web page, read from its HTML as text (nothing is run). */
export function extractPreview(html: string, base: string): { title: string; description: string; imageUrl: string | null } {
  const meta = new Map<string, string>();
  for (const m of html.matchAll(/<meta\b[^<>]{0,8192}>/gi)) {
    const tag = m[0];
    const key = (attr(tag, 'property') ?? attr(tag, 'name') ?? '').toLowerCase();
    const content = attr(tag, 'content');
    if (key !== '' && content !== undefined && !meta.has(key)) meta.set(key, content);
  }
  const titleTag = /<title\b[^<>]{0,1000}>([^<]{0,4000})/i.exec(html)?.[1];
  const title = clean(meta.get('og:title') ?? meta.get('twitter:title') ?? titleTag, 300);
  const description = clean(meta.get('og:description') ?? meta.get('description') ?? meta.get('twitter:description'), 600);
  const rawImage = meta.get('og:image') ?? meta.get('twitter:image');
  let imageUrl: string | null = null;
  if (rawImage !== undefined) {
    try {
      const u = new URL(decodeEntities(rawImage.trim()), base);
      if (u.protocol === 'http:' || u.protocol === 'https:') imageUrl = u.toString();
    } catch {
      imageUrl = null;
    }
  }
  return { title, description, imageUrl };
}

/** Reads a response body up to a byte cap. Larger: null, or with `truncate` the first `cap` bytes. */
export async function readCapped(body: ReadableStream<Uint8Array> | null, cap: number, truncate = false): Promise<Uint8Array | null> {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.length > cap) {
      await reader.cancel().catch(() => undefined);
      if (!truncate) return null;
      parts.push(value.subarray(0, cap - total));
      total = cap;
      break;
    }
    total += value.length;
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** An address on this computer or the local network (also written as an IPv6 form of one). */
export function isPrivateAddress(ip: string): boolean {
  let a = ip.toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const hex = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(a);
  if (hex) {
    const n = parseInt(hex[1]!, 16) * 65536 + parseInt(hex[2]!, 16);
    a = [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
  }
  a = a.replace(/^(?:::ffff:|64:ff9b::)(?=\d+\.)/, '');
  const v4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(a);
  if (v4) {
    const [x, y] = [Number(v4[1]), Number(v4[2])];
    return x === 0 || x === 10 || x === 127 || x >= 224 || (x === 100 && y >= 64 && y < 128) || (x === 169 && y === 254) || (x === 172 && y >= 16 && y < 32) || (x === 192 && y === 168) || (x === 198 && (y === 18 || y === 19));
  }
  return a === '::' || a === '::1' || /^(f[cd]|fe[89ab]|ff)/.test(a);
}
