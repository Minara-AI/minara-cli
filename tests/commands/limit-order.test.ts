/**
 * Integration tests for `limit-order create` input validation.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../src/config.js', () => ({
  requireAuth: vi.fn(),
  loadConfig: () => ({ baseUrl: 'https://api.minara.ai', confirmBeforeTransaction: false }),
}));

vi.mock('../../src/api/limitorder.js', () => ({
  createLimitOrder: vi.fn(),
  listLimitOrders: vi.fn(),
  getLimitOrder: vi.fn(),
  updateLimitOrder: vi.fn(),
  deleteLimitOrder: vi.fn(),
  cancelLimitOrder: vi.fn(),
}));

vi.mock('../../src/touchid.js', () => ({
  requireTouchId: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@inquirer/prompts', () => ({
  select: vi.fn(),
  input: vi.fn(),
  confirm: vi.fn(),
  number: vi.fn(),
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

const BASE_ARGS = ['--side', 'buy', '--token', '$BONK', '--condition', 'below', '--price', '0.00002', '--amount', '50', '--expiry', '24', '-y'];

async function fresh() {
  vi.resetModules();
  const utils = await import('../../src/utils.js');
  const api = await import('../../src/api/limitorder.js');
  const { limitOrderCommand } = await import('../../src/commands/limit-order.js');
  const createCmd = limitOrderCommand.commands.find((c) => c.name() === 'create')!;
  return { createCmd, lookup: vi.mocked(utils.lookupToken), createApi: vi.mocked(api.createLimitOrder) };
}

function trapExit() {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  return vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('exit'); }) as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireAuth).mockReturnValue({ accessToken: 'test-token' });
});

describe('limit-order create chain validation', () => {
  it('rejects an unsupported --chain before any API call', async () => {
    const { createCmd, createApi } = await fresh();
    const exitSpy = trapExit();

    await expect(createCmd.parseAsync(['--chain', 'notachain', ...BASE_ARGS], { from: 'user' })).rejects.toThrow('exit');
    expect(createApi).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });

  it('rejects a token that lives on a different chain', async () => {
    const { createCmd, lookup, createApi } = await fresh();
    lookup.mockResolvedValueOnce({ symbol: 'BONK', name: 'Bonk', address: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', chain: 'solana' });
    const exitSpy = trapExit();

    await expect(createCmd.parseAsync(['--chain', 'base', ...BASE_ARGS], { from: 'user' })).rejects.toThrow('exit');
    expect(createApi).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });

  it('sends the normalized chain when chain and token match', async () => {
    const { createCmd, lookup, createApi } = await fresh();
    lookup.mockResolvedValueOnce({ symbol: 'BONK', name: 'Bonk', address: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', chain: '101' });
    createApi.mockResolvedValue({ success: true, data: { id: 'lo1' } as never });
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await createCmd.parseAsync(['--chain', 'sol', ...BASE_ARGS], { from: 'user' });

    expect(createApi).toHaveBeenCalledWith('test-token', expect.objectContaining({ chain: 'solana' }));
  });
});

describe('limit-order cancel (M-316)', () => {
  const ORDER = {
    id: 'lo-123456789012345', chain: 'solana', side: 'sell', amount: '50', priceCondition: 'below',
    targetPrice: 0.00002, targetTokenCA: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', status: 'active',
  };

  async function freshCancel() {
    vi.resetModules();
    const utils = await import('../../src/utils.js');
    const api = await import('../../src/api/limitorder.js');
    const touch = await import('../../src/touchid.js');
    const { limitOrderCommand } = await import('../../src/commands/limit-order.js');
    const cancelCmd = limitOrderCommand.commands.find((c) => c.name() === 'cancel')!;
    return {
      cancelCmd,
      txConfirm: vi.mocked(utils.requireTransactionConfirmation),
      touchId: vi.mocked(touch.requireTouchId),
      listApi: vi.mocked(api.listLimitOrders),
      cancelApi: vi.mocked(api.cancelLimitOrder),
    };
  }

  it('shows the order in a transaction confirmation, then asks for Touch ID', async () => {
    const { cancelCmd, txConfirm, touchId, listApi, cancelApi } = await freshCancel();
    listApi.mockResolvedValue({ success: true, data: [ORDER] as never });
    cancelApi.mockResolvedValue({ success: true, data: {} as never });
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await cancelCmd.parseAsync([ORDER.id], { from: 'user' });

    expect(txConfirm).toHaveBeenCalledOnce();
    const details = txConfirm.mock.calls[0][2];
    expect(details?.chain).toBe('solana');
    expect(details?.extra).toContainEqual(['Trigger', 'price below $0.00002']);
    expect(details?.extra).toContainEqual(['Token', ORDER.targetTokenCA]);
    expect(touchId.mock.invocationCallOrder[0]).toBeLessThan(cancelApi.mock.invocationCallOrder[0]);
    expect(cancelApi).toHaveBeenCalledWith('test-token', ORDER.id);
  });

  it('-y skips the confirmation prompt but never Touch ID', async () => {
    const { cancelCmd, txConfirm, touchId, listApi, cancelApi } = await freshCancel();
    listApi.mockResolvedValue({ success: true, data: [ORDER] as never });
    cancelApi.mockResolvedValue({ success: true, data: {} as never });
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await cancelCmd.parseAsync([ORDER.id, '-y'], { from: 'user' });

    expect(txConfirm).not.toHaveBeenCalled();
    expect(touchId).toHaveBeenCalledOnce();
    expect(cancelApi).toHaveBeenCalled();
  });
});
