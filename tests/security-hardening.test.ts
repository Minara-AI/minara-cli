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

const configState: { confirmBeforeTransaction?: boolean; touchId?: boolean } = {};
vi.mock('../src/config.js', () => ({
  loadConfig: () => ({ baseUrl: 'https://api.minara.ai', ...configState }),
  getMinaraDir: () => '/tmp/minara-test',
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
} from '../src/utils.js';

const ESC = '\u001b';
const stripAnsi = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, '');

beforeEach(() => {
  vi.clearAllMocks();
  configState.confirmBeforeTransaction = undefined;
  configState.touchId = undefined;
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

  it('skips EVM native-token placeholders, which are chain-agnostic', () => {
    expect(() => assertTokenOnChain(
      { symbol: 'ETH', address: '0x0000000000000000000000000000000000000000', chain: 'ethereum' }, 'base',
    )).not.toThrow();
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
