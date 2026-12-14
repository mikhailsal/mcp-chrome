/**
 * Output Sanitizer - redaction and output-length limiting utility.
 *
 * Safely processes JavaScript execution results by:
 * 1. Redacting sensitive information (cookie/token/password, etc.)
 * 2. Limiting output size (50KB by default)
 * 3. Serializing deep objects
 */

export const DEFAULT_MAX_OUTPUT_BYTES = 50 * 1024;

export interface OutputSanitizerOptions {
  maxBytes?: number;
  maxDepth?: number;
  maxArrayLength?: number;
  maxObjectKeys?: number;
  maxStringLength?: number;
}

export interface SanitizedOutput {
  text: string;
  truncated: boolean;
  redacted: boolean;
  originalBytes: number;
}

const DEFAULT_MAX_DEPTH = 6;
const DEFAULT_MAX_ARRAY_LENGTH = 200;
const DEFAULT_MAX_OBJECT_KEYS = 200;
const DEFAULT_MAX_STRING_LENGTH = 10_000;

// Sensitive key markers that should be redacted.
// Based on the sensitive-key list from mcp-tools.js.
const SENSITIVE_KEY_MARKERS = [
  'cookie',
  'setcookie',
  'authorization',
  'proxyauthorization',
  'bearer',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'password',
  'passwd',
  'pwd',
  'secret',
  'clientsecret',
  'apikey',
  'session',
  'sessionid',
  'sid',
  'csrf',
  'xsrf',
  // Additional sensitive keys beyond the mcp-tools.js list.
  'credential',
  'privatekey',
  'accesskey',
  'auth',
  'oauth',
] as const;

/**
 * Redact and length-limit any value.
 */
export function sanitizeAndLimitOutput(
  value: unknown,
  options: OutputSanitizerOptions = {},
): SanitizedOutput {
  const maxBytes = normalizePositiveInt(options.maxBytes, DEFAULT_MAX_OUTPUT_BYTES);
  const maxDepth = normalizePositiveInt(options.maxDepth, DEFAULT_MAX_DEPTH);
  const maxArrayLength = normalizePositiveInt(options.maxArrayLength, DEFAULT_MAX_ARRAY_LENGTH);
  const maxObjectKeys = normalizePositiveInt(options.maxObjectKeys, DEFAULT_MAX_OBJECT_KEYS);
  const maxStringLength = normalizePositiveInt(options.maxStringLength, DEFAULT_MAX_STRING_LENGTH);

  const { value: sanitizedValue, redacted } = sanitizeValue(value, {
    maxDepth,
    maxArrayLength,
    maxObjectKeys,
    maxStringLength,
  });

  const formatted = formatValueForOutput(sanitizedValue);
  const truncated = truncateTextBytes(formatted, maxBytes);

  return {
    text: truncated.text,
    truncated: truncated.truncated,
    redacted,
    originalBytes: truncated.originalBytes,
  };
}

const SECRET_NAMES = [
  'access_token|refresh_token|id_token|api_key|apikey|password|passwd|pwd|secret',
  'sid|sidcc|apisid|sapisid|hsid|ssid|credential|auth|oauth|csrf|xsrf',
  'connect\\.sid|asp\\.net_sessionid|__(?:secure|host)-[a-z0-9_-]{0,64}sid[a-z0-9_-]{0,64}',
  '[a-z0-9_-]{0,64}(?:sessid|sessionid|session_id|session|token|secret|password|passwd)',
].join('|');
const SECRET_PARAM_RE = new RegExp(
  `(^|[?&;\\s"'])(${SECRET_NAMES})=("[^"]*"|'[^']*'|[^&#\\s;"']+)`,
  'gi',
);

/**
 * Redact sensitive information from a string.
 * Based on mcp-tools.js redaction logic, with additional Base64/Hex/cookie-query detection.
 */
export function sanitizeText(text: string): { text: string; redacted: boolean } {
  let out = text;
  let redacted = false;

  const replace = (
    re: RegExp,
    replacement: string | ((substring: string, ...args: string[]) => string),
  ) => {
    const next = out.replace(re, replacement as Parameters<typeof String.prototype.replace>[1]);
    if (next !== out) {
      out = next;
      redacted = true;
    }
  };

  // 1. Whole-string detection in the style of mcp-tools.js.
  // Cookie/query string shape detection: the WHOLE text must be made of
  // strict key=value pieces (see looksLikeCookieString / looksLikeQueryString).
  if (out.includes('=') && (looksLikeCookieString(out) || looksLikeQueryString(out))) {
    return { text: '[BLOCKED: Cookie/query string data]', redacted: true };
  }

  // Detect Base64-encoded data (20+ Base64 characters).
  if (/^[A-Za-z0-9+/]{20,}={0,2}$/.test(out)) {
    return { text: '[BLOCKED: Base64 encoded data]', redacted: true };
  }

  // Detect hex credentials (32+ hexadecimal characters).
  if (/^[a-f0-9]{32,}$/i.test(out)) {
    return { text: '[BLOCKED: Hex credential]', redacted: true };
  }

  // 2. Bearer token
  replace(/\bBearer\s+([A-Za-z0-9._~+/=-]+)\b/gi, 'Bearer <redacted>');

  // 3. JWT tokens in three-part format.
  replace(/\b[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '<redacted_jwt>');

  // 4. Sensitive values in URL query parameters and `; key=value` cookie lists: generic
  // names plus well-known session cookies (PHPSESSID, JSESSIONID, connect.sid, the Google
  // SID family) and any name ending in sessid/sessionid/session/token. A quoted value is
  // taken whole.
  replace(SECRET_PARAM_RE, (_m, p1, p2) => `${p1}${p2}=<redacted>`);

  // 5a. Cookie / Set-Cookie header or assignment: hide the whole `a=b; c=d; Path=/` run,
  // not only the first pair. The run stops at whitespace that does not follow a `;`.
  // A line that starts with `Cookie: ` or `Set-Cookie: ` is a header: its value may hold
  // spaces, quotes and commas, so it is hidden up to the end of the line.
  replace(
    /^([ \t]*)(set-cookie|cookie):[ \t]+[^\r\n]*/gim,
    (_m, ws, key) => `${ws}${key}=<redacted>`,
  );
  // Elsewhere: the label (a quote after it is allowed, as in a JSON key), then one run.
  replace(
    /\b(set-cookie|cookie)\b["']?\s*[:=]\s*["']?[^\s;"',]+(?:;[ \t]*[^\s;"',]+)*/gi,
    (_m, key) => `${key}=<redacted>`,
  );

  // 5b. Header-like key-value pairs.
  replace(
    /\b(authorization|x-api-key|api_key|apikey|password|passwd|pwd|secret|token|access_token|refresh_token|id_token|session|sid|credential|private_key|oauth)\b\s*[:=]\s*([^\s,;"']+)/gi,
    (_m, key) => `${key}=<redacted>`,
  );

  // 6. Embedded Base64 data inside mixed content.
  replace(/\b[A-Za-z0-9+/]{40,}={0,2}\b/g, '<redacted_base64>');

  // 7. Embedded long hex strings (for example API keys or hashes).
  replace(/\b[a-f0-9]{40,}\b/gi, '<redacted_hex>');

  return { text: out, redacted };
}

// Shape test, not a value test. Browsers join cookies with exactly `; `, and each piece
// starts with a token name directly followed by `=`. Code has statements, keywords,
// calls and spaces left of `=`. What comes after the `=` is never used to reject a
// piece, so one odd value (JSON, spaces, quotes, brackets) cannot unblock the string.
const NAME_START_RE = /^[A-Za-z0-9_.\-!#$%*+^|~:@/,[\]]+=/;
// A bare piece: an attribute flag (`Secure`) or a cookie without a name, which browsers
// print as the bare value. Statement keywords are not accepted as the first piece.
const COOKIE_FLAG_RE = /^[A-Za-z0-9_.~%/:-]+$/;
const COOKIE_ATTRIBUTE_RE = /^(?:Secure|HttpOnly|Partitioned|SameSite|Priority)$/i;
const ODD_NAME_FIRST_RE = /^[^\s=;]+=/;
// A cookie with an empty name is printed as `=value` (not `==`, which is code).
const EMPTY_NAME_PAIR_RE = /^=(?!=)/;
// A valueless query flag such as `debug` in `a=1&debug&b=2`.
const QUERY_FLAG_RE = /^[A-Za-z0-9_.-]+$/;
const WRAPPING_QUOTES_RE = /^(["'`])([\s\S]*)\1$/;
const CODE_KEYWORD_RE = /^(?:return|break|continue|debugger|else|do|try|finally|throw)$/;

/**
 * Check whether the whole string is a cookie string (`k=v; k2=v2`, also Set-Cookie
 * with attributes): split on `; `, at least two `name=` pieces, and at least half of
 * all pieces are `name=` pieces or bare flags such as `Secure`.
 */
function looksLikeCookieString(text: string): boolean {
  let s = (text || '').trim();
  // JSON.stringify(document.cookie) wraps the cookie string in quotes.
  const quoted = WRAPPING_QUOTES_RE.exec(s);
  if (quoted) s = quoted[2].trim();
  if (!s.includes('=') || !s.includes('; ')) return false;

  const parts = s.split('; ').filter((part) => part.trim());
  let pairs = 0;
  let flags = 0;
  let attributes = 0;
  const isPair = (part: string): boolean =>
    NAME_START_RE.test(part.trim()) || EMPTY_NAME_PAIR_RE.test(part.trim());
  const isBare = (part: string): boolean => COOKIE_FLAG_RE.test(part.trim());
  for (const part of parts) {
    if (isPair(part)) pairs += 1;
    else if (isBare(part)) {
      flags += 1;
      if (COOKIE_ATTRIBUTE_RE.test(part.trim())) attributes += 1;
    }
  }
  const first = parts[0].trim();
  // The first piece is a pair, a bare value, or a pair whose name has odd characters
  // (no whitespace left of `=`). Words with spaces (`return x`) mean code.
  const firstOk =
    isPair(first) ||
    ODD_NAME_FIRST_RE.test(first) ||
    (isBare(first) && !CODE_KEYWORD_RE.test(first));
  // One pair plus attribute flags is a Set-Cookie value.
  const enough = pairs >= 2 || (pairs >= 1 && attributes >= 1);
  return enough && firstOk && (pairs + flags) * 2 >= parts.length;
}

/**
 * Check whether the whole string is a query string (`k=v&k2=v2`, optional leading `?`):
 * split on `&`, every piece starts with `name=` (so `a&&b` and `x=1&&y` are code), and
 * there are at least two pieces. Values may contain anything.
 */
function looksLikeQueryString(text: string): boolean {
  const s = (text || '').trim().replace(/^\?/, '');
  if (!s.includes('=') || !s.includes('&')) return false;

  const parts = s.split('&');
  if (parts.length < 2) return false;
  // Every piece is `name=...`, or a bare flag; at least two are pairs and the first is one.
  const isPair = (part: string): boolean => NAME_START_RE.test(part);
  const pairs = parts.filter(isPair).length;
  return isPair(parts[0]) && pairs >= 2 && parts.every((p) => isPair(p) || QUERY_FLAG_RE.test(p));
}

function sanitizeValue(
  value: unknown,
  limits: {
    maxDepth: number;
    maxArrayLength: number;
    maxObjectKeys: number;
    maxStringLength: number;
  },
): { value: unknown; redacted: boolean } {
  const { maxDepth, maxArrayLength, maxObjectKeys, maxStringLength } = limits;
  const seen = new WeakMap<object, unknown>();
  let redacted = false;

  const walk = (v: unknown, depth: number): unknown => {
    if (depth < 0) return '[MaxDepth]';

    if (typeof v === 'string') {
      const sanitized = sanitizeText(v);
      if (sanitized.redacted) redacted = true;
      let s = sanitized.text;
      if (s.length > maxStringLength) {
        s = `${s.slice(0, maxStringLength)}... [truncated ${s.length - maxStringLength} chars]`;
      }
      return s;
    }

    if (
      v === null ||
      typeof v === 'number' ||
      typeof v === 'boolean' ||
      typeof v === 'bigint' ||
      typeof v === 'undefined'
    ) {
      return v;
    }

    if (typeof v === 'symbol') return v.toString();
    if (typeof v === 'function') return `[Function${v.name ? `: ${v.name}` : ''}]`;

    if (typeof v !== 'object') return String(v);

    const obj = v as Record<string, unknown>;

    if (seen.has(obj)) return '[Circular]';

    if (Array.isArray(obj)) {
      const out: unknown[] = [];
      seen.set(obj, out);
      const len = Math.min(obj.length, maxArrayLength);
      for (let i = 0; i < len; i++) {
        out.push(walk(obj[i], depth - 1));
      }
      if (obj.length > maxArrayLength) out.push('[...truncated]');
      return out;
    }

    const out: Record<string, unknown> = {};
    seen.set(obj, out);

    const keys = Object.keys(obj);
    const len = Math.min(keys.length, maxObjectKeys);
    for (let i = 0; i < len; i++) {
      const key = keys[i];
      if (isSensitiveKey(key)) {
        out[key] = '<redacted>';
        redacted = true;
        continue;
      }
      out[key] = walk(obj[key], depth - 1);
    }
    if (keys.length > maxObjectKeys) out.__truncated__ = true;

    return out;
  };

  return { value: walk(value, maxDepth), redacted };
}

function isSensitiveKey(key: string): boolean {
  const normalized = normalizeKey(key);
  return SENSITIVE_KEY_MARKERS.some((marker) => normalized.includes(marker));
}

function normalizeKey(key: string): string {
  return (key || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function formatValueForOutput(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'undefined') return 'undefined';

  try {
    return safeJsonStringify(value);
  } catch {
    return String(value);
  }
}

function safeJsonStringify(value: unknown): string {
  const seen = new WeakSet<object>();
  return JSON.stringify(value, (_key, val) => {
    if (typeof val === 'bigint') return `${val.toString()}n`;
    if (typeof val === 'symbol') return val.toString();
    if (typeof val === 'function') return `[Function${val.name ? `: ${val.name}` : ''}]`;
    if (val && typeof val === 'object') {
      if (seen.has(val)) return '[Circular]';
      seen.add(val);
    }
    return val;
  });
}

function truncateTextBytes(
  text: string,
  maxBytes: number,
): { text: string; truncated: boolean; originalBytes: number } {
  const originalBytes = byteLength(text);
  if (originalBytes <= maxBytes) {
    return { text, truncated: false, originalBytes };
  }

  const suffix = `\n... [truncated to ${maxBytes} bytes; original ${originalBytes} bytes]`;
  const suffixBytes = byteLength(suffix);
  const budget = Math.max(0, maxBytes - suffixBytes);

  // Use binary search to find an appropriate truncation point.
  let lo = 0;
  let hi = text.length;

  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = text.slice(0, mid);
    if (byteLength(candidate) <= budget) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  const prefix = text.slice(0, lo);
  return { text: prefix + suffix, truncated: true, originalBytes };
}

function byteLength(text: string): number {
  try {
    return new TextEncoder().encode(text).length;
  } catch {
    return text.length;
  }
}

function normalizePositiveInt(value: unknown, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.max(1, n);
}
