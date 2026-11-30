/**
 * Integration tests for the swap command.
 *
 * The swap command:
 * - Uses `swaps` (plural) API endpoint
 * - Derives chain from token lookup (no chain selection)
 * - Single confirmation via requireTransactionConfirmation
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../src/config.js', () => ({
  requireAuth: vi.fn(),
  loadConfig: () => ({ baseUrl: 'https://api.minara.ai', confirmBeforeTransaction: false }),
}));

vi.mock('../../src/api/crosschain.js', () => ({
  swaps: vi.fn(),
  swapsSimulate: vi.fn(),
}));

vi.mock('../../src/api/client.js', () => ({
  get: vi.fn().mockResolvedValue({ success: true, data: [] }),
  post: vi.fn().mockResolvedValue({ success: true, data: {} }),
}));

vi.mock('../../src/touchid.js', () => ({
  requireTouchId: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@inquirer/prompts', () => ({
  select: vi.fn(),
  input: vi.fn(),
}));

vi.mock('ora', () => ({
  default: () => ({ start: () => ({ stop: () => {}, text: '' }) }),
}));

vi.mock('../../src/utils.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/utils.js')>();
  return {
    ...actual,
    lookupToken: vi.fn(),
    requireTransactionConfirmation: vi.fn().mockResolvedValue(undefined),
  };
});

import { requireAuth } from '../../src/config.js';
import { swaps } from '../../src/api/crosschain.js';
import { select, input } from '@inquirer/prompts';
import { lookupToken, requireTransactionConfirmation } from '../../src/utils.js';

const mockRequireAuth = vi.mocked(requireAuth);
const mockSwaps = vi.mocked(swaps);
const mockSelect = vi.mocked(select);
const mockInput = vi.mocked(input);
const mockLookupToken = vi.mocked(lookupToken);
const mockTxConfirm = vi.mocked(requireTransactionConfirmation);

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireAuth.mockReturnValue({ accessToken: 'swap-token' });
  mockTxConfirm.mockResolvedValue(undefined);
});

describe('swap command', () => {
  it('should require authentication', async () => {
    mockSelect.mockResolvedValueOnce('buy');
    mockInput.mockResolvedValueOnce('$SOL');
    mockLookupToken.mockResolvedValueOnce({
      symbol: 'SOL', name: 'Solana', address: 'So11111111111111111111111111111111111111112', chain: 'sol',
    });
    mockInput.mockResolvedValueOnce('100');

    const { swapCommand } = await import('../../src/commands/swap.js');
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    mockSwaps.mockResolvedValue({ success: true, data: [{ txId: 'tx1' }] });
    await swapCommand.parseAsync([], { from: 'user' });

    expect(mockRequireAuth).toHaveBeenCalledOnce();
    logSpy.mockRestore();
  });

  it('should call swaps API when confirmed', async () => {
    mockSelect.mockResolvedValueOnce('sell');
    mockInput.mockResolvedValueOnce('0xABC');
    mockLookupToken.mockResolvedValueOnce({
      symbol: 'BONK', name: 'Bonk', address: '0xABC', chain: 'sol',
    });
    mockInput.mockResolvedValueOnce('50');
    mockSwaps.mockResolvedValue({ success: true, data: [{ txId: 'swap1' }] });

    const { swapCommand } = await import('../../src/commands/swap.js');
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await swapCommand.parseAsync([], { from: 'user' });

    expect(mockSwaps).toHaveBeenCalledWith('swap-token', [{
      chain: 'solana',
      side: 'sell',
      tokenAddress: '0xABC',
      buyUsdAmountOrSellTokenAmount: '50',
    }]);

    logSpy.mockRestore();
  });

  it('should derive chain from token lookup (no chain prompt)', async () => {
    mockSelect.mockResolvedValueOnce('buy');
    mockInput.mockResolvedValueOnce('$ETH');
    mockLookupToken.mockResolvedValueOnce({
      symbol: 'ETH', name: 'Ethereum', address: '0x0000000000000000000000000000000000000000', chain: 'base',
    });
    mockInput.mockResolvedValueOnce('200');
    mockSwaps.mockResolvedValue({ success: true, data: [{ txId: 'tx2' }] });

    const { swapCommand } = await import('../../src/commands/swap.js');
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await swapCommand.parseAsync([], { from: 'user' });

    expect(mockSelect).toHaveBeenCalledTimes(1);
    const selectCalls = mockSelect.mock.calls;
    expect(selectCalls[0][0]).toHaveProperty('message', 'Action:');

    logSpy.mockRestore();
  });
});

describe('swap quote preview', () => {
  async function fresh() {
    vi.resetModules();
    const utils = await import('../../src/utils.js');
    const api = await import('../../src/api/crosschain.js');
    const { swapCommand } = await import('../../src/commands/swap.js');
    return {
      swapCommand,
      lookup: vi.mocked(utils.lookupToken),
      txConfirm: vi.mocked(utils.requireTransactionConfirmation),
      swapsApi: vi.mocked(api.swaps),
      simulateApi: vi.mocked(api.swapsSimulate),
    };
  }

  const SIM_RESULT = {
    increased: [{ token: { symbol: 'BONK', name: 'Bonk', address: 'DezX', decimals: 5 }, amount: '1000000000', amountInUSD: null }],
    decreased: [{ token: { symbol: 'USDC', name: 'USD Coin', address: 'EPjF', decimals: 6 }, amount: '100000000', amountInUSD: null }],
    totalFeeInUsd: '0', gasFeeInUsd: '0', serviceFeeInUsd: '0', lpFeeInUsd: '0',
    slippageBps: 50, priceImpact: '0.12',
  };

  it('shows expected output, fees and slippage before asking for confirmation', async () => {
    const { swapCommand, lookup, txConfirm, swapsApi, simulateApi } = await fresh();
    lookup.mockResolvedValueOnce({ symbol: 'BONK', name: 'Bonk', address: 'DezX', chain: 'solana' });
    simulateApi.mockResolvedValue({ success: true, data: [SIM_RESULT] as never });
    swapsApi.mockResolvedValue({ success: true, data: [{ txId: 'tx' }] });
    txConfirm.mockResolvedValue(undefined);
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a) => { logs.push(a.join(' ')); });

    await swapCommand.parseAsync(['-s', 'buy', '-t', '$BONK', '-a', '100'], { from: 'user' });

    const out = logs.join('\n');
    expect(out).toContain('Tokens Received');
    expect(out).toContain('Slippage');
    expect(simulateApi.mock.invocationCallOrder[0]).toBeLessThan(txConfirm.mock.invocationCallOrder[0]);
    expect(txConfirm.mock.invocationCallOrder[0]).toBeLessThan(swapsApi.mock.invocationCallOrder[0]);
  });

  it('warns but still lets the user decide when the quote is unavailable', async () => {
    const { swapCommand, lookup, txConfirm, swapsApi, simulateApi } = await fresh();
    lookup.mockResolvedValueOnce({ symbol: 'BONK', name: 'Bonk', address: 'DezX', chain: 'solana' });
    simulateApi.mockResolvedValue({ success: false, error: { code: 500, message: 'down' } });
    swapsApi.mockResolvedValue({ success: true, data: [{ txId: 'tx' }] });
    txConfirm.mockResolvedValue(undefined);
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a) => { logs.push(a.join(' ')); });

    await swapCommand.parseAsync(['-s', 'buy', '-t', '$BONK', '-a', '100'], { from: 'user' });

    expect(logs.join('\n')).toContain('Could not fetch a quote');
    expect(txConfirm).toHaveBeenCalledOnce();
  });

  it('does not fetch a quote with -y (no prompt to inform)', async () => {
    const { swapCommand, lookup, swapsApi, simulateApi } = await fresh();
    lookup.mockResolvedValueOnce({ symbol: 'BONK', name: 'Bonk', address: 'DezX', chain: 'solana' });
    swapsApi.mockResolvedValue({ success: true, data: [{ txId: 'tx' }] });
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await swapCommand.parseAsync(['-s', 'buy', '-t', '$BONK', '-a', '100', '-y'], { from: 'user' });

    expect(simulateApi).not.toHaveBeenCalled();
    expect(swapsApi).toHaveBeenCalled();
  });

  it('rejects --chain that does not match the token', async () => {
    const { swapCommand, lookup, swapsApi } = await fresh();
    lookup.mockResolvedValueOnce({ symbol: 'BONK', name: 'Bonk', address: 'DezX', chain: 'solana' });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('exit'); }) as never);

    await expect(swapCommand.parseAsync(['-s', 'buy', '-t', '$BONK', '-a', '100', '-c', 'base', '-y'], { from: 'user' }))
      .rejects.toThrow('exit');
    expect(swapsApi).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });
});

describe('swap input validation', () => {
  it('rejects an invalid --side before looking up the token', async () => {
    vi.resetModules();
    const utils = await import('../../src/utils.js');
    const api = await import('../../src/api/crosschain.js');
    const { swapCommand } = await import('../../src/commands/swap.js');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('exit'); }) as never);

    await expect(swapCommand.parseAsync(['-s', 'short', '-t', '$BONK', '-a', '10', '-y'], { from: 'user' }))
      .rejects.toThrow('exit');
    expect(vi.mocked(utils.lookupToken)).not.toHaveBeenCalled();
    expect(vi.mocked(api.swaps)).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });
});
