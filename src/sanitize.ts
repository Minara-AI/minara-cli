/**
 * Terminal sanitization for untrusted text (server / on-chain / AI output).
 *
 * Kept dependency-free so the API client can sanitize every response at the
 * boundary without pulling in prompt / spinner modules.
 */

// CSI (ESC [ … final byte), OSC (ESC ] … BEL | ESC \), and two-byte ESC sequences
// eslint-disable-next-line no-control-regex
const ANSI_SEQUENCE_RE = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[@-Z\\-_]/g;
// C0 controls (except \t and \n), DEL, C1 controls, and bidi override / isolate characters
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Strip terminal control sequences from untrusted text (token metadata, API
 * messages, chat output) so it cannot recolor, move the cursor, rewrite
 * earlier lines, set the clipboard (OSC 52) or visually reorder characters.
 *
 * - Single-line mode (default): tabs and line breaks become a space so a value
 *   cannot fake extra rows in a confirmation prompt.
 * - Multiline mode: `\n` is kept (CRLF / lone CR are normalised to `\n`).
 */
export function sanitizeTerminal(value: unknown, opts: { multiline?: boolean } = {}): string {
  let s = String(value ?? '');
  s = s.replace(ANSI_SEQUENCE_RE, '');
  s = opts.multiline ? s.replace(/\r\n?/g, '\n') : s.replace(/[\t\n\r]+/g, ' ');
  return s.replace(CONTROL_CHAR_RE, '');
}

/**
 * Recursively apply {@link sanitizeTerminal} to every string inside a
 * payload. Keys are always sanitized in single-line mode; values use
 * `opts.multiline` (default: single-line, for table / key-value display).
 * The API client uses multiline mode on every response so line breaks in
 * long text (chat, analysis, descriptions) survive.
 */
export function sanitizeDeep<T>(value: T, opts: { multiline?: boolean } = {}): T {
  if (typeof value === 'string') return sanitizeTerminal(value, opts) as T;
  if (Array.isArray(value)) return value.map((v) => sanitizeDeep(v, opts)) as T;
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[sanitizeTerminal(k)] = sanitizeDeep(v, opts);
    }
    return out as T;
  }
  return value;
}
