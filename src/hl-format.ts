/**
 * Hyperliquid perp order formatting and result parsing.
 *
 * Tick / lot rules (https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/tick-and-lot-size):
 * - price: at most 5 significant figures and at most `6 - szDecimals`
 *   decimal places; integer prices are always valid
 * - size: at most `szDecimals` decimal places
 * - wire strings are plain decimals with no exponent and no trailing zeros
 *   (trailing zeros change the signed payload and the order is rejected)
 * - new orders must be worth at least $10; a reduce-only order that closes
 *   the whole position is exempt
 */

export const HL_PERP_MAX_DECIMALS = 6;
export const HL_MIN_ORDER_USD = 10;
/** Price buffer for market (IOC) orders, same as the official SDKs. */
export const MARKET_SLIPPAGE = 0.01;

const DECIMAL_RE = /^\d+(?:\.\d+)?$/;

/** A plain positive decimal ("0.5", "97000"): no sign, exponent, hex or spaces. */
export function isPositiveDecimal(value: string): boolean {
  return DECIMAL_RE.test(value.trim()) && Number(value) > 0;
}

function decimalsFor(szDecimals: number): number {
  return Math.max(0, HL_PERP_MAX_DECIMALS - Math.max(0, Math.floor(szDecimals)));
}

/** Plain decimal string without leading or trailing zeros: "007.50" → "7.5". */
export function canonicalDecimal(value: string): string {
  let s = value.trim();
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  s = s.replace(/^0+(?=\d)/, '');
  return s;
}

/** Round a price to the nearest valid perp price and return its wire string. */
export function formatHlPrice(px: number, szDecimals: number): string {
  if (!Number.isFinite(px) || px <= 0) throw new Error(`Invalid price: ${px}`);
  // toPrecision may use exponent notation (1.0201e+5); Number() parses it back
  const sig5 = Number(px.toPrecision(5));
  const out = canonicalDecimal(sig5.toFixed(decimalsFor(szDecimals)));
  if (!(Number(out) > 0)) throw new Error(`Price ${px} is below the smallest tick for this asset`);
  return out;
}

/** Worst acceptable price for a market (IOC) order, 1% through the mark price. */
export function marketOrderPrice(markPx: number, isBuy: boolean, szDecimals: number): string {
  return formatHlPrice(markPx * (isBuy ? 1 + MARKET_SLIPPAGE : 1 - MARKET_SLIPPAGE), szDecimals);
}

/** Size wire string, rounded to the asset's size decimals. */
export function formatHlSize(sz: number, szDecimals: number): string {
  if (!Number.isFinite(sz) || sz <= 0) throw new Error(`Invalid size: ${sz}`);
  const out = canonicalDecimal(sz.toFixed(Math.max(0, Math.floor(szDecimals))));
  if (!(Number(out) > 0)) throw new Error(`Size ${sz} is below the smallest lot for this asset`);
  return out;
}

/** Why a user-entered price would be rejected by Hyperliquid, or null if it is valid. */
export function hlPriceError(value: string, szDecimals: number): string | null {
  const s = value.trim();
  if (!isPositiveDecimal(s)) return 'must be a plain positive number';
  const [intPart, frac = ''] = s.split('.');
  const fracDigits = frac.replace(/0+$/, '');
  if (fracDigits === '') return null; // integer prices are always valid
  const maxDecimals = decimalsFor(szDecimals);
  if (fracDigits.length > maxDecimals) return `has more than ${maxDecimals} decimal place(s)`;
  const sigDigits = (intPart + fracDigits).replace(/^0+/, '');
  if (sigDigits.length > 5) return 'has more than 5 significant figures';
  return null;
}

/** Why a user-entered size would be rejected by Hyperliquid, or null if it is valid. */
export function hlSizeError(value: string, szDecimals: number): string | null {
  const s = value.trim();
  if (!isPositiveDecimal(s)) return 'must be a plain positive number';
  const fracDigits = (s.split('.')[1] ?? '').replace(/0+$/, '');
  const max = Math.max(0, Math.floor(szDecimals));
  if (fracDigits.length > max) return `has more than ${max} decimal place(s)`;
  return null;
}

// ─── Order results ───────────────────────────────────────────────────────

export type HlOrderStatus =
  | { kind: 'filled'; totalSz: string; avgPx: string }
  | { kind: 'resting'; oid?: number }
  | { kind: 'error'; message: string }
  | { kind: 'other'; value: string };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function findStatuses(data: unknown, depth = 0): unknown[] | null {
  if (!isPlainObject(data) || depth > 4) return null;
  if (Array.isArray(data.statuses)) return data.statuses;
  for (const v of Object.values(data)) {
    const found = findStatuses(v, depth + 1);
    if (found) return found;
  }
  return null;
}

/**
 * Per-order statuses from a place-orders response. Hyperliquid answers
 * `{status:'ok', response:{data:{statuses:[...]}}}` even when an order is
 * rejected, so a successful HTTP response alone does not mean it executed.
 * Returns null when the response carries no statuses.
 */
export function extractOrderStatuses(data: unknown): HlOrderStatus[] | null {
  if (isPlainObject(data) && data.status === 'err' && typeof data.response === 'string') {
    return [{ kind: 'error', message: data.response }];
  }
  const raw = findStatuses(data);
  if (!raw) return null;
  return raw.map((s): HlOrderStatus => {
    if (isPlainObject(s)) {
      if (typeof s.error === 'string') return { kind: 'error', message: s.error };
      if (isPlainObject(s.filled)) {
        return { kind: 'filled', totalSz: String(s.filled.totalSz ?? ''), avgPx: String(s.filled.avgPx ?? '') };
      }
      if (isPlainObject(s.resting)) {
        return { kind: 'resting', oid: typeof s.resting.oid === 'number' ? s.resting.oid : undefined };
      }
      return { kind: 'other', value: JSON.stringify(s) };
    }
    return { kind: 'other', value: String(s) };
  });
}
