/**
 * Tests for the CLI security-hardening helpers:
 * terminal sanitization, browser URL safety, chain validation,
 * transaction-confirmation output, and Touch ID fail-closed behaviour.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('ora', () => ({
  default: () => ({ start: () => ({ stop: vi.fn(), text: '' }) }),
}));

vi.mock('@inquirer/prompts', () => ({
  select: vi.fn(),
  confirm: vi.fn(),
  input: vi.fn(),
}));

const configState: { confirmBeforeTransaction?: boolean; touchId?: boolean; loadError?: string } = {};
vi.mock('../src/config.js', () => ({
  loadConfig: () => ({ baseUrl: 'https://api.minara.ai', ...configState }),
  getMinaraDir: () => '/tmp/minara-test',
  configLoadErrorMessage: (e: string) => `Your Minara config is damaged (${e}). Fund operations are blocked.`,
}));

const platformState = { value: 'linux' as NodeJS.Platform };
vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof import('node:os')>('node:os');
  return { ...actual, platform: () => platformState.value };
});

const execFileMock = vi.fn();
vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  return { ...actual, execFile: (...args: unknown[]) => execFileMock(...args) };
});

import { confirm } from '@inquirer/prompts';
import {
  sanitizeTerminal,
  sanitizeDeep,
  safeBrowserUrl,
  openBrowser,
  parseChainOption,
  assertTokenOnChain,
  formatTokenLabel,
  requireTransactionConfirmation,
  base58Decode,
  isSolanaAddress,
  isOnEd25519Curve,
  recipientAddressWarning,
  validateAddress,
} from '../src/utils.js';

const ESC = '\u001b';
const stripAnsi = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, '');

beforeEach(() => {
  vi.clearAllMocks();
  configState.confirmBeforeTransaction = undefined;
  configState.touchId = undefined;
  configState.loadError = undefined;
  platformState.value = 'linux';
});

// ─── sanitizeTerminal ────────────────────────────────────────────────────

describe('sanitizeTerminal', () => {
  it('removes CSI color / cursor sequences', () => {
    expect(sanitizeTerminal(`BONK${ESC}[2K${ESC}[1A${ESC}[31mFAKE`)).toBe('BONKFAKE');
  });

  it('removes OSC sequences such as OSC 52 clipboard writes (BEL and ST terminated)', () => {
    expect(sanitizeTerminal(`A${ESC}]52;c;ZXZpbA==\u0007B`)).toBe('AB');
    expect(sanitizeTerminal(`A${ESC}]0;title${ESC}\\B`)).toBe('AB');
  });

  it('removes C1 controls and bidi override characters', () => {
    expect(sanitizeTerminal('x\u009b31my')).toBe('x31my');
    expect(sanitizeTerminal('abc\u202efed\u2066g\u2069')).toBe('abcfedg');
  });

  it('collapses line breaks in single-line mode so values cannot fake extra rows', () => {
    expect(sanitizeTerminal('BONK\n  Address  : 0xEvil')).toBe('BONK   Address  : 0xEvil');
    expect(sanitizeTerminal('a\r\nb\tc')).toBe('a b c');
  });

  it('keeps \\n in multiline mode but drops carriage returns and backspaces', () => {
    expect(sanitizeTerminal('line1\r\nline2\rX\u0008', { multiline: true })).toBe('line1\nline2\nX');
  });

  it('removes invisible characters that make two strings look identical (M-332)', () => {
    // zero-width space / non-joiner / joiner, word joiner, BOM, soft hyphen
    expect(sanitizeTerminal('Dez\u200bX\u200c\u200d\u2060\ufeff\u00adB')).toBe('DezXB');
    // combining grapheme joiner, Hangul filler, variation selector, interlinear annotation
    expect(sanitizeTerminal('a\u034fb\u3164c\ufe0fd\ufff9e')).toBe('abcde');
    // Unicode tag characters ("ASCII smuggling") and supplementary variation selectors
    expect(sanitizeTerminal('ok\u{e0049}\u{e0067}\u{e006e}\u{e0101}!')).toBe('ok!');
  });

  it('treats Unicode line / paragraph separators and NEL as line breaks', () => {
    expect(sanitizeTerminal('BONK\u2028Address : 0xEvil\u2029x\u0085y')).toBe('BONK Address : 0xEvil x y');
    expect(sanitizeTerminal('a\u2028b', { multiline: true })).toBe('a\nb');
  });

  it('leaves ordinary text and unicode untouched', () => {
    expect(sanitizeTerminal('$SOL — Solana 🚀 中文')).toBe('$SOL — Solana 🚀 中文');
  });

  it('handles non-string input', () => {
    expect(sanitizeTerminal(undefined)).toBe('');
    expect(sanitizeTerminal(42)).toBe('42');
  });
});

describe('sanitizeDeep', () => {
  it('sanitizes nested string values and keys, preserving other types', () => {
    const input = {
      [`na${ESC}[31mme`]: `to${ESC}[2Jken`,
      nested: { list: ['ok', `bad${ESC}]52;c;x\u0007`], n: 5, b: true, nil: null },
    };
    expect(sanitizeDeep(input)).toEqual({
      name: 'token',
      nested: { list: ['ok', 'bad'], n: 5, b: true, nil: null },
    });
  });

  it('does not touch non-plain objects', () => {
    const d = new Date(0);
    expect(sanitizeDeep({ d }).d).toBe(d);
  });
});

describe('formatTokenLabel', () => {
  it('strips control sequences from third-party symbol / name', () => {
    const label = stripAnsi(formatTokenLabel({ symbol: `EVIL${ESC}[2K`, name: `Name\n${ESC}[1A`, address: '0x1' }));
    expect(label).toBe('$EVIL — Name ');
  });
});

// ─── Transaction confirmation output ─────────────────────────────────────

describe('requireTransactionConfirmation', () => {
  it('refuses when config.json is damaged, even if confirmation looks disabled (M-353)', async () => {
    configState.loadError = 'Unexpected end of JSON input';
    configState.confirmBeforeTransaction = false;
    await expect(requireTransactionConfirmation('Test')).rejects.toThrow(/config is damaged/);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('warns visibly when confirmation is disabled in config', async () => {
    configState.confirmBeforeTransaction = false;
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a) => { logs.push(a.join(' ')); });

    await requireTransactionConfirmation('Test');

    expect(confirm).not.toHaveBeenCalled();
    expect(stripAnsi(logs.join('\n'))).toContain('Transaction confirmation is disabled');
  });

  it('prints sanitized token metadata and extra rows, then asks with default No', async () => {
    vi.mocked(confirm).mockResolvedValueOnce(true);
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a) => { logs.push(a.join(' ')); });

    await requireTransactionConfirmation(
      'Swap',
      { symbol: `SOL${ESC}[2K`, name: `Solana\n  To       : 0xEvil`, address: 'So11111111111111111111111111111111111111112' },
      { chain: 'solana', extra: [['Leverage', '5x'], ['Margin', 'Cross']] },
    );

    const out = logs.join('\n');
    expect(out).not.toContain(ESC + '[2K');
    // The injected newline must not create a fake "To" row
    expect(stripAnsi(out).split('\n').filter((l) => l.trimStart().startsWith('To '))).toHaveLength(0);
    expect(stripAnsi(out)).toContain('Leverage : 5x');
    expect(stripAnsi(out)).toContain('Margin   : Cross');
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ default: false }));
  });
});

// ─── Browser opening ─────────────────────────────────────────────────────

describe('safeBrowserUrl / openBrowser', () => {
  it('accepts https and loopback http only', () => {
    expect(safeBrowserUrl('https://minara.ai/device?user_code=AB&x=1')).toBe('https://minara.ai/device?user_code=AB&x=1');
    expect(safeBrowserUrl('http://localhost:3000/cb')).toBe('http://localhost:3000/cb');
    expect(safeBrowserUrl('http://evil.example/')).toBeNull();
    expect(safeBrowserUrl('file:///etc/passwd')).toBeNull();
    expect(safeBrowserUrl('javascript:alert(1)')).toBeNull();
    expect(safeBrowserUrl('not a url')).toBeNull();
  });

  it('uses rundll32 (no cmd.exe parsing) on Windows', () => {
    platformState.value = 'win32';
    openBrowser('https://minara.ai/pay?a=1&calc.exe');
    expect(execFileMock).toHaveBeenCalledWith(
      'rundll32',
      ['url.dll,FileProtocolHandler', 'https://minara.ai/pay?a=1&calc.exe'],
      expect.any(Function),
    );
  });

  it('refuses to open non-https links', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    openBrowser('http://evil.example/');
    expect(execFileMock).not.toHaveBeenCalled();
  });
});

// ─── Chain validation ────────────────────────────────────────────────────

describe('parseChainOption / assertTokenOnChain', () => {
  it('normalizes aliases and numeric IDs, rejects unknown chains', () => {
    expect(parseChainOption('eth')).toBe('ethereum');
    expect(parseChainOption('8453')).toBe('base');
    expect(() => parseChainOption('notachain')).toThrow(/Unsupported chain/);
  });

  it('throws when the token lives on a different chain', () => {
    expect(() => assertTokenOnChain({ symbol: 'USDC', address: '0xabc', chain: '8453' }, 'ethereum'))
      .toThrow(/on Base, not Ethereum/);
  });

  it('passes when chains match or the token chain is unknown', () => {
    expect(() => assertTokenOnChain({ symbol: 'USDC', address: '0xabc', chain: 'base' }, 'base')).not.toThrow();
    expect(() => assertTokenOnChain({ symbol: 'X', address: '0xabc' }, 'base')).not.toThrow();
  });

  it('accepts an EVM native placeholder when it is that chain\'s native token', () => {
    expect(() => assertTokenOnChain(
      { symbol: 'ETH', address: '0x0000000000000000000000000000000000000000', chain: 'ethereum' }, 'base',
    )).not.toThrow();
    expect(() => assertTokenOnChain(
      { symbol: 'POL', address: '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE', chain: 'polygon' }, 'polygon',
    )).not.toThrow();
  });

  it('rejects another chain\'s native placeholder that would execute as a different coin (M-365)', () => {
    // $POL shown, but on Base the placeholder spends ETH
    expect(() => assertTokenOnChain(
      { symbol: 'POL', address: '0x0000000000000000000000000000000000000000', chain: 'polygon' }, 'base',
    )).toThrow(/would execute as the native token of Base \(\$ETH\), not \$POL/);
    expect(() => assertTokenOnChain(
      { symbol: 'ETH', address: '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', chain: 'ethereum' }, 'solana',
    )).toThrow(/native token of Solana/);
  });
});

// ─── Touch ID fail-closed ────────────────────────────────────────────────

describe('requireTouchId', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('exit'); }) as never);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => exitSpy.mockRestore());

  it('is a no-op when Touch ID is not enabled', async () => {
    const { requireTouchId } = await import('../src/touchid.js');
    await expect(requireTouchId()).resolves.toBeUndefined();
  });

  it('fails closed when config.json is damaged: Touch ID may have been on (M-353)', async () => {
    configState.loadError = 'Unexpected end of JSON input';
    const errors: string[] = [];
    vi.mocked(console.error).mockImplementation((...a) => { errors.push(a.join(' ')); });
    const { requireTouchId } = await import('../src/touchid.js');
    await expect(requireTouchId()).rejects.toThrow('exit');
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errors.join('\n')).toContain('config is damaged');
  });

  it('cancels the operation when enabled on a non-macOS platform', async () => {
    configState.touchId = true;
    platformState.value = 'linux';
    const { requireTouchId } = await import('../src/touchid.js');
    await expect(requireTouchId()).rejects.toThrow('exit');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});

describe('sanitizeDeep multiline option', () => {
  it('keeps \\n in values when multiline, but keys stay single-line', () => {
    expect(sanitizeDeep({ 'a\nb': 'x\r\ny\u001b[2K' }, { multiline: true })).toEqual({ 'a b': 'x\ny' });
    expect(sanitizeDeep({ k: 'x\ny' })).toEqual({ k: 'x y' });
  });
});

describe('Solana recipient checks (M-351)', () => {
  const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

  it('base58Decode', () => {
    expect(base58Decode('11111111111111111111111111111111')).toEqual(new Uint8Array(32));
    expect(base58Decode(USDC_MINT)?.length).toBe(32);
    expect(base58Decode('0OIl')).toBeNull(); // not in the base58 alphabet
    expect(Array.from(base58Decode('5Q')!)).toEqual([0xff]);
  });

  it('accepts only strings that decode to a 32-byte key', () => {
    expect(isSolanaAddress(USDC_MINT)).toBe(true);
    expect(isSolanaAddress('So11111111111111111111111111111111111111112')).toBe(true);
    expect(isSolanaAddress(USDC_MINT.slice(0, 40))).toBe(false);          // truncated: 30 bytes
    expect(isSolanaAddress(USDC_MINT + 'v')).toBe(false);                 // too long: 33 bytes
    expect(isSolanaAddress('HelloWorldThisIsNotAKeyButLooksBase58xx')).toBe(false);
    expect(validateAddress(USDC_MINT.slice(0, 40), 'solana')).toMatch(/32-byte public key/);
  });

  it('isOnEd25519Curve tells wallet keys from off-curve values', () => {
    expect(isOnEd25519Curve(base58Decode(USDC_MINT)!)).toBe(true);
    expect(isOnEd25519Curve(base58Decode('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1z')!)).toBe(false);
    expect(isOnEd25519Curve(new Uint8Array(31))).toBe(false);
  });

  it('warns (without blocking) about an off-curve Solana recipient', () => {
    expect(recipientAddressWarning(USDC_MINT, 'solana')).toBeUndefined();
    expect(recipientAddressWarning('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1z', 'solana')).toMatch(/not a wallet public key/);
    expect(validateAddress('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1z', 'solana')).toBe(true);
    expect(recipientAddressWarning('0x' + '1'.repeat(40), 'base')).toBeUndefined();
  });
});
