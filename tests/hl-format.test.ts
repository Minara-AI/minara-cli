import { describe, it, expect } from 'vitest';
import {
  canonicalDecimal, extractOrderStatuses, formatHlPrice, formatHlSize,
  hlPriceError, hlSizeError, isPositiveDecimal, marketOrderPrice,
} from '../src/hl-format.js';

// Rules: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/tick-and-lot-size

describe('formatHlPrice', () => {
  it('never uses exponent notation (prices of 100,000 and above)', () => {
    // (101000 * 1.01).toPrecision(5) === "1.0201e+5", which is not a valid wire price
    expect(formatHlPrice(102010.5, 5)).toBe('102010');
    expect(marketOrderPrice(101000, true, 5)).toBe('102010');
    expect(marketOrderPrice(101000, false, 5)).toBe('99990');
  });

  it('drops trailing zeros (they change the signed payload)', () => {
    expect(formatHlPrice(3535, 4)).toBe('3535');
    expect(marketOrderPrice(3500, true, 4)).toBe('3535');
    expect(marketOrderPrice(3500, false, 4)).toBe('3465');
  });

  it('keeps at most 5 significant figures', () => {
    expect(formatHlPrice(97000.55, 5)).toBe('97001');
    expect(formatHlPrice(3456.789, 4)).toBe('3456.8');
  });

  it('keeps at most 6 - szDecimals decimal places', () => {
    // 5 significant figures would be 0.12468, but szDecimals 2 allows 4 decimals
    expect(formatHlPrice(0.1246845, 2)).toBe('0.1247');
    expect(formatHlPrice(0.00123456, 0)).toBe('0.001235');
    expect(formatHlPrice(0.012345678, 0)).toBe('0.012346');
  });

  it('rejects prices that are not positive or below the smallest tick', () => {
    expect(() => formatHlPrice(0, 2)).toThrow();
    expect(() => formatHlPrice(Number.NaN, 2)).toThrow();
    expect(() => formatHlPrice(0.000001, 4)).toThrow(/smallest tick/);
  });

  it('always produces a price Hyperliquid accepts, close to the input', () => {
    const prices = [0.0000123, 0.00045678, 0.0123456, 0.987654, 1.23456, 7.654321, 23.45678,
      123.4567, 999.999, 3456.789, 12345.67, 99999.9, 101234.5, 987654.3];
    for (const px of prices) {
      for (let szDecimals = 0; szDecimals <= 5; szDecimals++) {
        let out: string;
        try { out = formatHlPrice(px, szDecimals); } catch { continue; } // too small for this lot size
        expect(out, `${px} / ${szDecimals}`).toMatch(/^\d+(\.\d*[1-9])?$/);
        expect(hlPriceError(out, szDecimals), `${px} / ${szDecimals} → ${out}`).toBeNull();
        // Where the tick allows at least 4 significant digits, rounding stays well inside the 1% buffer
        if (px * 10 ** (6 - szDecimals) >= 1000) {
          expect(Math.abs(Number(out) - px) / px, `${px} / ${szDecimals} → ${out}`).toBeLessThan(0.001);
        }
      }
    }
  });
});

describe('hlPriceError', () => {
  it('accepts valid prices', () => {
    expect(hlPriceError('123456', 5)).toBeNull(); // integers are always valid
    expect(hlPriceError('97001', 5)).toBeNull();
    expect(hlPriceError('3456.8', 4)).toBeNull();
    expect(hlPriceError('3456.80', 4)).toBeNull(); // trailing zeros are not significant
    expect(hlPriceError('1234.5', 2)).toBeNull();
    expect(hlPriceError('0.001234', 0)).toBeNull();
  });

  it('rejects too many decimals or significant figures', () => {
    expect(hlPriceError('97000.55', 5)).toMatch(/more than 1 decimal/);
    expect(hlPriceError('1234.56', 2)).toMatch(/5 significant figures/);
    // Official example: 12345.6 is not valid (6 significant figures, not an integer)
    expect(hlPriceError('12345.6', 0)).toMatch(/5 significant figures/);
    expect(hlPriceError('0.0012345', 0)).toMatch(/more than 6 decimal/);
  });

  it('rejects anything that is not a plain positive decimal', () => {
    for (const bad of ['1e3', '0x10', '-1', '0', '', ' ', '1,000', 'abc', 'Infinity']) {
      expect(hlPriceError(bad, 2), bad).toMatch(/plain positive number/);
    }
  });
});

describe('sizes', () => {
  it('hlSizeError enforces szDecimals', () => {
    expect(hlSizeError('0.00023', 5)).toBeNull();
    expect(hlSizeError('1.50', 1)).toBeNull();
    expect(hlSizeError('0.000231', 5)).toMatch(/more than 5 decimal/);
    expect(hlSizeError('1.55', 1)).toMatch(/more than 1 decimal/);
    expect(hlSizeError('3', 0)).toBeNull();
    expect(hlSizeError('0.5', 0)).toMatch(/more than 0 decimal/);
    expect(hlSizeError('1e-3', 5)).toMatch(/plain positive number/);
  });

  it('formatHlSize rounds to szDecimals without trailing zeros', () => {
    expect(formatHlSize(0.5, 4)).toBe('0.5');
    expect(formatHlSize(2.8571, 4)).toBe('2.8571');
    expect(formatHlSize(12, 2)).toBe('12');
    expect(() => formatHlSize(0, 2)).toThrow();
    expect(() => formatHlSize(Number.NaN, 2)).toThrow();
  });

  it('canonicalDecimal strips leading and trailing zeros', () => {
    expect(canonicalDecimal('007.50')).toBe('7.5');
    expect(canonicalDecimal('0.10')).toBe('0.1');
    expect(canonicalDecimal('100.000')).toBe('100');
    expect(canonicalDecimal('10')).toBe('10');
    expect(canonicalDecimal('0.5')).toBe('0.5');
  });

  it('isPositiveDecimal', () => {
    expect(isPositiveDecimal('0.1')).toBe(true);
    expect(isPositiveDecimal('5')).toBe(true);
    expect(isPositiveDecimal('0')).toBe(false);
    expect(isPositiveDecimal('1e3')).toBe(false);
    expect(isPositiveDecimal('0x10')).toBe(false);
  });
});

describe('extractOrderStatuses', () => {
  const hl = (statuses: unknown[]) => ({ status: 'ok', response: { type: 'order', data: { statuses } } });

  it('reads Hyperliquid per-order statuses', () => {
    expect(extractOrderStatuses(hl([{ filled: { totalSz: '0.1', avgPx: '3501.2', oid: 7 } }])))
      .toEqual([{ kind: 'filled', totalSz: '0.1', avgPx: '3501.2' }]);
    expect(extractOrderStatuses(hl([{ resting: { oid: 7 } }]))).toEqual([{ kind: 'resting', oid: 7 }]);
    expect(extractOrderStatuses(hl([{ error: 'Order could not immediately match against any resting orders. asset=1' }])))
      .toEqual([{ kind: 'error', message: 'Order could not immediately match against any resting orders. asset=1' }]);
    expect(extractOrderStatuses(hl(['waitingForFill']))).toEqual([{ kind: 'other', value: 'waitingForFill' }]);
  });

  it('finds statuses wherever the backend nests them', () => {
    expect(extractOrderStatuses({ result: hl([{ error: 'Order must have minimum value of $10.' }]) }))
      .toEqual([{ kind: 'error', message: 'Order must have minimum value of $10.' }]);
    expect(extractOrderStatuses({ statuses: [{ filled: { totalSz: '1', avgPx: '2' } }] }))
      .toEqual([{ kind: 'filled', totalSz: '1', avgPx: '2' }]);
  });

  it('treats a top-level Hyperliquid error as a rejection', () => {
    expect(extractOrderStatuses({ status: 'err', response: 'User or API Wallet 0xabc does not exist.' }))
      .toEqual([{ kind: 'error', message: 'User or API Wallet 0xabc does not exist.' }]);
  });

  it('returns null when there is nothing to read', () => {
    expect(extractOrderStatuses({})).toBeNull();
    expect(extractOrderStatuses(undefined)).toBeNull();
    expect(extractOrderStatuses('ok')).toBeNull();
  });
});
