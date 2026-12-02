/**
 * Terminal sanitization for untrusted text (server / on-chain / AI output).
 *
 * Kept dependency-free so the API client can sanitize every response at the
 * boundary without pulling in prompt / spinner modules.
 */

// CSI (ESC [ … final byte), OSC (ESC ] … BEL | ESC \), and two-byte ESC sequences
// eslint-disable-next-line no-control-regex
const ANSI_SEQUENCE_RE = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[@-Z\\-_]/g;
// Removed outright:
// - C0 controls (except \t and \n), DEL and C1 controls
// - bidi marks, overrides and isolates (ALM, LRM/RLM, LRE…RLO, LRI…PDI)
// - invisible / zero-width characters that make two strings look identical:
//   soft hyphen, combining grapheme joiner, Hangul / Khmer fillers,
//   Mongolian variation selectors, ZWSP/ZWNJ/ZWJ, word joiner and invisible
//   operators, variation selectors, BOM, interlinear annotation, musical
//   format characters, and Unicode tag characters ("ASCII smuggling")
// eslint-disable-next-line no-control-regex, no-misleading-character-class
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb\u{1d173}-\u{1d17a}\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/gu;
// Line separator / paragraph separator / NEL behave like line breaks in some terminals
const LINE_BREAK_RE = /\r\n?|[\u0085\u2028\u2029]/g;

/**
 * Strip terminal control sequences from untrusted text (token metadata, API
 * messages, chat output) so it cannot recolor, move the cursor, rewrite
 * earlier lines, set the clipboard (OSC 52) or visually reorder characters.
 *
 * - Single-line mode (default): tabs and line breaks become a space so a value
 *   cannot fake extra rows in a confirmation prompt.
 * - Multiline mode: `\n` is kept (CRLF, lone CR, NEL and the Unicode line /
 *   paragraph separators are normalised to `\n`).
 */
export function sanitizeTerminal(value: unknown, opts: { multiline?: boolean } = {}): string {
  let s = String(value ?? '');
  s = s.replace(ANSI_SEQUENCE_RE, '');
  s = s.replace(LINE_BREAK_RE, '\n');
  if (!opts.multiline) s = s.replace(/[\t\n]+/g, ' ');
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
