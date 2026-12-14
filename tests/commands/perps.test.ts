/**
 * Integration tests for perps command — wallets, sweep, create-wallet,
 * rename-wallet, transfer, and autopilot wallet selection.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../src/config.js', () => ({
  requireAuth: vi.fn(),
  loadConfig: () => ({ baseUrl: 'https://api.minara.ai', confirmBeforeTransaction: false }),
}));

vi.mock('../../src/api/perps.js', () => ({
  listSubAccounts: vi.fn(),
  createSubAccount: vi.fn(),
  renameSubAccount: vi.fn(),
  getSubAccountSummary: vi.fn(),
  getAggregatedSummary: vi.fn(),
  sweepFunds: vi.fn(),
  transferFunds: vi.fn(),
  getStrategies: vi.fn(),
  getAccountSummary: vi.fn(),
  enableStrategy: vi.fn(),
  disableStrategy: vi.fn(),
  createStrategy: vi.fn(),
  getSupportedSymbols: vi.fn(),
  updateStrategy: vi.fn(),
  getPerformanceMetrics: vi.fn(),
  getRecords: vi.fn(),
  getMinEquityValue: vi.fn(),
  setMinEquityValue: vi.fn(),
  getPerpsAddress: vi.fn(),
  getAssetMeta: vi.fn().mockResolvedValue([]),
  getOpenOrders: vi.fn().mockResolvedValue([]),
  getUserFills: vi.fn().mockResolvedValue([]),
  getUserLeverage: vi.fn().mockResolvedValue([]),
  placeOrders: vi.fn(),
  cancelOrders: vi.fn(),
  deposit: vi.fn(),
  withdraw: vi.fn(),
  updateLeverage: vi.fn(),
  getFundRecords: vi.fn(),
  getDecisions: vi.fn(),
  claimRewards: vi.fn(),
  priceAnalysis: vi.fn(),
  getSubAccountRecords: vi.fn(),
  getSubAccountFills: vi.fn(),
  getSubAccountOpenOrders: vi.fn(),
  getCompletedTrades: vi.fn(),
  getTokenPrices: vi.fn(),
  getEquityHistory: vi.fn(),
  getPositions: vi.fn(),
  modifyOrders: vi.fn(),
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
  default: () => ({ start: () => ({ stop: () => { }, text: '' }) }),
}));

vi.mock('../../src/utils.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/utils.js')>();
  return {
    ...actual,
    requireTransactionConfirmation: vi.fn().mockResolvedValue(undefined),
  };
});

import { requireAuth } from '../../src/config.js';
import * as perpsApi from '../../src/api/perps.js';
import { select, input, confirm, number } from '@inquirer/prompts';

const mockRequireAuth = vi.mocked(requireAuth);
const mockListSubAccounts = vi.mocked(perpsApi.listSubAccounts);
const mockCreateSubAccount = vi.mocked(perpsApi.createSubAccount);
const mockRenameSubAccount = vi.mocked(perpsApi.renameSubAccount);
const mockGetSubAccountSummary = vi.mocked(perpsApi.getSubAccountSummary);
const mockGetAggregatedSummary = vi.mocked(perpsApi.getAggregatedSummary);
const mockSweepFunds = vi.mocked(perpsApi.sweepFunds);
const mockTransferFunds = vi.mocked(perpsApi.transferFunds);
const mockGetStrategies = vi.mocked(perpsApi.getStrategies);
const mockGetAccountSummary = vi.mocked(perpsApi.getAccountSummary);
const mockEnableStrategy = vi.mocked(perpsApi.enableStrategy);
const mockDisableStrategy = vi.mocked(perpsApi.disableStrategy);
const mockCreateStrategy = vi.mocked(perpsApi.createStrategy);
const mockGetSupportedSymbols = vi.mocked(perpsApi.getSupportedSymbols);
const mockGetAssetMeta = vi.mocked(perpsApi.getAssetMeta);
const mockUpdateLeverage = vi.mocked(perpsApi.updateLeverage);
const mockSelect = vi.mocked(select);
const mockInput = vi.mocked(input);
const mockConfirm = vi.mocked(confirm);
const mockNumber = vi.mocked(number);

function getCmd(name: string) {
  // lazy import so each test gets a fresh singleton (Commander caches state)
  return import('../../src/commands/perps.js').then((m) =>
    m.perpsCommand.commands.find((c) => c.name() === name || c.aliases().includes(name))!,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireAuth.mockReturnValue({ accessToken: 'test-token' });
  // Default: no autopilot strategies (tests that need one override this)
  mockGetStrategies.mockResolvedValue({ success: true, data: [] as never });
  // Default: return HL-format summary for any sub-account so wallet pickers work
  mockGetSubAccountSummary.mockResolvedValue({
    success: true,
    data: {
      marginSummary: { accountValue: '100', totalNtlPos: '0', totalMarginUsed: '0' },
      withdrawable: '50',
      assetPositions: [],
    },
  });
});

const WALLET_DEFAULT = {
  _id: 'w-default', name: 'Main', address: '0xAAA', isDefault: true,
  equityValue: 1000, dispatchableValue: 500, totalUnrealizedPnl: 50, totalMarginUsed: 200,
  positions: [],
};
const WALLET_SUB1 = {
  _id: 'w-sub1', name: 'Bot-1', address: '0xBBB', isDefault: false,
  equityValue: 300, dispatchableValue: 100, totalUnrealizedPnl: -10, totalMarginUsed: 80,
  positions: [],
};

// ─── wallets ─────────────────────────────────────────────────────────────

describe('perps wallets command', () => {
  it('should list all wallets with equity and autopilot status', async () => {
    mockListSubAccounts.mockResolvedValue({
      success: true, data: [WALLET_DEFAULT, WALLET_SUB1] as never,
    });
    mockGetStrategies.mockResolvedValue({
      success: true, data: [
        { _id: 'strat1', status: 'active', symbols: ['BTC'], subAccountId: 'w-default' },
      ] as never,
    });
    mockGetSubAccountSummary
      .mockResolvedValueOnce({
        success: true,
        data: { equityValue: 1000, dispatchableValue: 500, totalUnrealizedPnl: 50, totalMarginUsed: 200, positions: [] },
      })
      .mockResolvedValueOnce({
        success: true,
        data: { equityValue: 300, dispatchableValue: 100, totalUnrealizedPnl: -10, totalMarginUsed: 80, positions: [] },
      });
    mockGetAggregatedSummary.mockResolvedValue({
      success: true, data: { totalEquity: 1300, totalUnrealizedPnl: 40 },
    });

    const cmd = await getCmd('wallets');
    const output: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      output.push(args.join(' '));
    });

    await cmd.parseAsync([], { from: 'user' });
    const full = output.join('\n');

    expect(full).toContain('Main');
    expect(full).toContain('Bot-1');
    expect(full).toContain('0xAAA');
    expect(full).toContain('0xBBB');
    expect(full).toContain('Aggregated');

    logSpy.mockRestore();
  });

  it('should show info when no wallets found', async () => {
    mockListSubAccounts.mockResolvedValue({ success: true, data: [] as never });
    mockGetStrategies.mockResolvedValue({ success: true, data: [] as never });

    const cmd = await getCmd('wallets');
    const output: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      output.push(args.join(' '));
    });

    await cmd.parseAsync([], { from: 'user' });
    expect(output.join('\n')).toContain('No perps wallets');

    logSpy.mockRestore();
  });
});

// ─── create-wallet ──────────────────────────────────────────────────────

describe('perps create-wallet command', () => {
  it('should create a wallet with --name flag', async () => {
    mockCreateSubAccount.mockResolvedValue({
      success: true, data: { _id: 'new-w', name: 'Sniper', address: '0xCCC' } as never,
    });

    const cmd = await getCmd('create-wallet');
    const output: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      output.push(args.join(' '));
    });

    await cmd.parseAsync(['-n', 'Sniper'], { from: 'user' });

    expect(mockCreateSubAccount).toHaveBeenCalledWith('test-token', { name: 'Sniper' });
    expect(output.join('\n')).toContain('Sniper');
    expect(output.join('\n')).toContain('0xCCC');

    logSpy.mockRestore();
  });

  it('should handle API error gracefully', async () => {
    mockCreateSubAccount.mockResolvedValue({
      success: false, error: { code: 400, message: 'Name too long' },
    } as never);

    const cmd = await getCmd('create-wallet');
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('exit');
    }) as never);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => { });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => { });

    await expect(
      cmd.parseAsync(['-n', 'ValidName'], { from: 'user' }),
    ).rejects.toThrow('exit');

    exitSpy.mockRestore();
    logSpy.mockRestore();
    errSpy.mockRestore();
  });
});

// ─── rename-wallet ──────────────────────────────────────────────────────

describe('perps rename-wallet command', () => {
  it('should rename a selected wallet', async () => {
    mockListSubAccounts.mockResolvedValue({
      success: true, data: [WALLET_DEFAULT, WALLET_SUB1] as never,
    });
    mockSelect.mockResolvedValueOnce(WALLET_SUB1 as never);
    mockInput.mockResolvedValueOnce('Renamed' as never);
    mockRenameSubAccount.mockResolvedValue({ success: true } as never);

    const cmd = await getCmd('rename-wallet');
    const output: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      output.push(args.join(' '));
    });

    await cmd.parseAsync([], { from: 'user' });

    expect(mockRenameSubAccount).toHaveBeenCalledWith('test-token', {
      subAccountId: 'w-sub1',
      name: 'Renamed',
    });
    expect(output.join('\n')).toContain('Renamed');

    logSpy.mockRestore();
  });
});

// ─── sweep ──────────────────────────────────────────────────────────────

describe('perps sweep command', () => {
  it('should sweep funds from sub-wallet when autopilot is OFF', async () => {
    mockListSubAccounts.mockResolvedValue({
      success: true, data: [WALLET_DEFAULT, WALLET_SUB1] as never,
    });
    mockGetStrategies.mockResolvedValue({
      success: true, data: [
        { _id: 'strat1', status: 'disabled', symbols: ['BTC'], subAccountId: 'w-sub1' },
      ] as never,
    });
    mockSelect.mockResolvedValueOnce(WALLET_SUB1 as never);
    mockSweepFunds.mockResolvedValue({ success: true, data: { txHash: '0xSweep' } });

    const cmd = await getCmd('sweep');
    const output: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      output.push(args.join(' '));
    });

    await cmd.parseAsync(['-y'], { from: 'user' });

    expect(mockSweepFunds).toHaveBeenCalledWith('test-token', { subAccountId: 'w-sub1' });
    expect(output.join('\n')).toContain('swept');

    logSpy.mockRestore();
  });

  it('should block sweep when autopilot is ON for the wallet', async () => {
    mockListSubAccounts.mockResolvedValue({
      success: true, data: [WALLET_DEFAULT, WALLET_SUB1] as never,
    });
    mockGetStrategies.mockResolvedValue({
      success: true, data: [
        { _id: 'strat1', status: 'active', symbols: ['BTC'], subAccountId: 'w-sub1' },
      ] as never,
    });
    mockSelect.mockResolvedValueOnce(WALLET_SUB1 as never);

    const cmd = await getCmd('sweep');
    const output: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      output.push(args.join(' '));
    });

    await cmd.parseAsync(['-y'], { from: 'user' });

    expect(mockSweepFunds).not.toHaveBeenCalled();
    expect(output.join('\n')).toContain('is ON for');

    logSpy.mockRestore();
  });

  it('should show info when no sub-wallets exist', async () => {
    mockListSubAccounts.mockResolvedValue({
      success: true, data: [WALLET_DEFAULT] as never,
    });
    mockGetStrategies.mockResolvedValue({ success: true, data: [] as never });

    const cmd = await getCmd('sweep');
    const output: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      output.push(args.join(' '));
    });

    await cmd.parseAsync([], { from: 'user' });
    expect(output.join('\n')).toContain('No sub-wallets');

    logSpy.mockRestore();
  });
});

// ─── transfer ───────────────────────────────────────────────────────────

describe('perps transfer command', () => {
  it('should transfer funds between wallets', async () => {
    mockListSubAccounts.mockResolvedValue({
      success: true, data: [WALLET_DEFAULT, WALLET_SUB1] as never,
    });
    // First select: from wallet, second: to wallet
    mockSelect.mockResolvedValueOnce(WALLET_DEFAULT as never);
    mockSelect.mockResolvedValueOnce(WALLET_SUB1 as never);
    const mockNumber = vi.mocked((await import('@inquirer/prompts')).number);
    mockNumber.mockResolvedValueOnce(50 as never);
    mockTransferFunds.mockResolvedValue({ success: true, data: { txHash: '0xTransfer' } });

    const cmd = await getCmd('transfer');
    const output: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      output.push(args.join(' '));
    });

    await cmd.parseAsync(['-y'], { from: 'user' });

    expect(mockTransferFunds).toHaveBeenCalledWith('test-token', {
      fromSubAccountId: undefined,  // default wallet → omitted
      toSubAccountId: 'w-sub1',
      amount: 50,
    });
    expect(output.join('\n')).toContain('Transferred');

    logSpy.mockRestore();
  });

  it('the transfer confirmation shows From and To wallets', async () => {
    mockListSubAccounts.mockResolvedValue({ success: true, data: [WALLET_DEFAULT, WALLET_SUB1] as never });
    const mockNumber = vi.mocked((await import('@inquirer/prompts')).number);
    mockSelect.mockReset();
    mockNumber.mockReset();
    mockSelect.mockResolvedValueOnce(WALLET_DEFAULT as never);
    mockSelect.mockResolvedValueOnce(WALLET_SUB1 as never);
    mockNumber.mockResolvedValueOnce(50 as never);
    mockTransferFunds.mockResolvedValue({ success: true, data: { txHash: '0xTransfer' } });
    vi.spyOn(console, 'log').mockImplementation(() => {});

    const cmd = await getCmd('transfer');
    cmd.setOptionValue('yes', undefined); // the singleton keeps -y from the previous test
    await cmd.parseAsync([], { from: 'user' });

    const utils = await import('../../src/utils.js');
    const call = vi.mocked(utils.requireTransactionConfirmation).mock.calls[0];
    expect(call[2]?.extra).toEqual([['From', 'Main (default)'], ['To', 'Bot-1']]);
  });

  it('should require at least 2 wallets', async () => {
    mockListSubAccounts.mockResolvedValue({
      success: true, data: [WALLET_DEFAULT] as never,
    });

    const cmd = await getCmd('transfer');
    const output: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      output.push(args.join(' '));
    });

    await cmd.parseAsync([], { from: 'user' });
    expect(output.join('\n')).toContain('at least 2 wallets');

    logSpy.mockRestore();
  });
});

// ─── autopilot (wallet selection) ────────────────────────────────────────

describe('perps autopilot command', () => {
  const setupAutopilotMocks = () => {
    mockGetSupportedSymbols.mockResolvedValue({
      success: true, data: ['BTC', 'ETH', 'SOL'] as never,
    });
    vi.mocked(perpsApi.getPerformanceMetrics).mockResolvedValue({
      success: true, data: { totalPnl: 100, winRate: 55 },
    });
    vi.mocked(perpsApi.getRecords).mockResolvedValue({
      success: true, data: [] as never,
    });
  };

  it('should let user select wallet and enable single strategy', async () => {
    setupAutopilotMocks();
    mockListSubAccounts.mockResolvedValue({
      success: true, data: [WALLET_DEFAULT, WALLET_SUB1] as never,
    });
    mockGetStrategies.mockResolvedValue({
      success: true, data: [
        { _id: 'strat1', name: 'Alpha', status: 'disabled', symbols: ['BTC'], subAccountId: 'w-default' },
      ] as never,
    });
    // 1st select: pick wallet
    // (single strategy auto-selected, dashboard shown)
    // 2nd select: enable, 3rd select: back
    mockSelect.mockResolvedValueOnce(WALLET_DEFAULT as never);
    mockSelect.mockResolvedValueOnce('on' as never);
    mockSelect.mockResolvedValueOnce('back' as never);
    mockEnableStrategy.mockResolvedValue({ success: true, data: {} });

    const cmd = await getCmd('autopilot');
    const output: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      output.push(args.join(' '));
    });

    await cmd.parseAsync([], { from: 'user' });

    expect(mockEnableStrategy).toHaveBeenCalledWith('test-token', 'strat1');
    expect(output.join('\n')).toContain('ON');
    expect(output.join('\n')).toContain('Alpha');

    logSpy.mockRestore();
  });

  it('should disable autopilot for selected wallet', async () => {
    setupAutopilotMocks();
    mockListSubAccounts.mockResolvedValue({
      success: true, data: [WALLET_DEFAULT, WALLET_SUB1] as never,
    });
    mockGetStrategies.mockResolvedValue({
      success: true, data: [
        { _id: 'strat2', name: 'Beta', status: 'active', symbols: ['ETH'], subAccountId: 'w-sub1' },
      ] as never,
    });
    // 1st: pick wallet, (single strategy auto-selected, dashboard shown)
    // 2nd: off, confirm, 3rd: back
    mockSelect.mockResolvedValueOnce(WALLET_SUB1 as never);
    mockSelect.mockResolvedValueOnce('off' as never);
    mockConfirm.mockResolvedValueOnce(true as never);
    mockSelect.mockResolvedValueOnce('back' as never);
    mockDisableStrategy.mockResolvedValue({ success: true, data: {} });

    const cmd = await getCmd('autopilot');
    const output: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      output.push(args.join(' '));
    });

    await cmd.parseAsync([], { from: 'user' });

    expect(mockDisableStrategy).toHaveBeenCalledWith('test-token', 'strat2');
    expect(output.join('\n')).toContain('OFF');

    logSpy.mockRestore();
  });

  it('should create strategy when wallet has none', async () => {
    setupAutopilotMocks();
    mockListSubAccounts.mockResolvedValue({
      success: true, data: [WALLET_SUB1] as never,
    });
    mockGetStrategies.mockResolvedValue({ success: true, data: [] as never });
    // No strategies → create/attach prompt: create, symbols input, config input
    mockSelect.mockResolvedValueOnce('create' as never);
    mockInput.mockResolvedValueOnce('BTC,ETH' as never);
    mockInput.mockResolvedValueOnce('{}' as never);
    mockCreateStrategy.mockResolvedValue({ success: true, data: {} });

    const cmd = await getCmd('autopilot');
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => { });

    await cmd.parseAsync([], { from: 'user' });

    expect(mockCreateStrategy).toHaveBeenCalledWith('test-token', {
      symbols: ['BTC', 'ETH'],
      subAccountId: 'w-sub1',
      strategyConfig: undefined,
    });

    logSpy.mockRestore();
  });

  it('should show all strategies and let user pick when multiple exist', async () => {
    setupAutopilotMocks();
    mockListSubAccounts.mockResolvedValue({
      success: true, data: [WALLET_DEFAULT] as never,
    });
    mockGetStrategies.mockResolvedValue({
      success: true, data: [
        { _id: 'strat1', name: 'Alpha', status: 'active', symbols: ['BTC'], subAccountId: 'w-default' },
        { _id: 'strat2', name: 'Beta', status: 'disabled', symbols: ['ETH', 'SOL'] },
      ] as never,
    });
    const stratBeta = { active: false, strategyId: 'strat2', name: 'Beta', symbols: ['ETH', 'SOL'], raw: {} };
    // 1 wallet auto-selected → 2 strategies listed → pick strat2 → dashboard → back
    mockSelect.mockResolvedValueOnce(stratBeta as never);
    mockSelect.mockResolvedValueOnce('back' as never);

    const cmd = await getCmd('autopilot');
    const output: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      output.push(args.join(' '));
    });

    await cmd.parseAsync([], { from: 'user' });

    const full = output.join('\n');
    expect(full).toContain('Alpha');
    expect(full).toContain('Beta');
    expect(full).toContain('strat2');

    logSpy.mockRestore();
  });
});

// ─── positions (multi-wallet) ───────────────────────────────────────────

describe('perps positions command (multi-wallet)', () => {
  it('should display positions per wallet', async () => {
    mockListSubAccounts.mockResolvedValue({
      success: true, data: [WALLET_DEFAULT, WALLET_SUB1] as never,
    });
    mockGetSubAccountSummary
      .mockResolvedValueOnce({
        success: true,
        data: { equityValue: 1000, totalUnrealizedPnl: 50, totalMarginUsed: 200, positions: [] },
      })
      .mockResolvedValueOnce({
        success: true,
        data: {
          equityValue: 300, totalUnrealizedPnl: -10, totalMarginUsed: 80,
          positions: [{ symbol: 'BTC', side: 'long', size: '0.1', entryPrice: '60000' }],
        },
      });
    mockGetAggregatedSummary.mockResolvedValue({
      success: true, data: { totalEquity: 1300, totalUnrealizedPnl: 40, totalMarginUsed: 280 },
    });

    const cmd = await getCmd('positions');
    const output: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      output.push(args.join(' '));
    });

    await cmd.parseAsync([], { from: 'user' });
    const full = output.join('\n');

    expect(full).toContain('Main');
    expect(full).toContain('Bot-1');
    expect(full).toContain('Total positions');

    logSpy.mockRestore();
  });

  it('should fallback to legacy API when no wallets returned', async () => {
    mockListSubAccounts.mockResolvedValue({ success: true, data: [] as never });
    mockGetAccountSummary.mockResolvedValue({
      success: true,
      data: { equityValue: 500, totalUnrealizedPnl: 0, totalMarginUsed: 100, positions: [] },
    });

    const cmd = await getCmd('positions');
    const output: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      output.push(args.join(' '));
    });

    await cmd.parseAsync([], { from: 'user' });
    const full = output.join('\n');

    expect(full).toContain('No open positions');
    expect(mockGetAccountSummary).toHaveBeenCalled();

    logSpy.mockRestore();
  });
});

// ─── leverage ───────────────────────────────────────────────────────────

describe('perps leverage command', () => {
  const ASSETS = [
    { name: 'BTC', maxLeverage: 50, szDecimals: 5, markPx: 65000 },
    { name: 'ETH', maxLeverage: 50, szDecimals: 4, markPx: 3500 },
    { name: 'SOL', maxLeverage: 20, szDecimals: 3, markPx: 150 },
  ];

  beforeEach(() => {
    vi.resetModules();
    mockRequireAuth.mockReturnValue({ accessToken: 'test-token' });
    mockGetSubAccountSummary.mockResolvedValue({
      success: true,
      data: {
        marginSummary: { accountValue: '100', totalNtlPos: '0', totalMarginUsed: '0' },
        withdrawable: '50',
        assetPositions: [],
      },
    });
    // Current ETH / SOL positions use cross margin: `leverage` keeps that mode (M-469)
    vi.mocked(perpsApi.getPerpsAddress).mockResolvedValue('0xAAA');
    vi.mocked(perpsApi.getUserLeverage).mockResolvedValue([
      { coin: 'ETH', leverageValue: 5, leverageType: 'cross', maxLeverage: 50 },
      { coin: 'SOL', leverageValue: 5, leverageType: 'cross', maxLeverage: 20 },
    ] as never);
  });

  it('should set leverage non-interactively with --symbol and --leverage flags', async () => {
    mockListSubAccounts.mockResolvedValue({
      success: true, data: [WALLET_DEFAULT] as never,
    });
    mockGetAssetMeta.mockResolvedValue(ASSETS);
    mockUpdateLeverage.mockResolvedValue({ success: true, data: undefined });

    const cmd = await getCmd('leverage');
    const output: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      output.push(args.join(' '));
    });

    await cmd.parseAsync(['-s', 'ETH', '-l', '2'], { from: 'user' });

    expect(mockUpdateLeverage).toHaveBeenCalledWith('test-token', {
      symbol: 'ETH',
      isCross: true,
      leverage: 2,
      subAccountId: undefined,
    });
    expect(output.join('\n')).toContain('2x');
    expect(output.join('\n')).toContain('ETH');

    logSpy.mockRestore();
  });

  it('should set leverage on specific wallet with --wallet flag', async () => {
    mockListSubAccounts.mockResolvedValue({
      success: true, data: [WALLET_DEFAULT, WALLET_SUB1] as never,
    });
    mockGetAssetMeta.mockResolvedValue(ASSETS);
    mockUpdateLeverage.mockResolvedValue({ success: true, data: undefined });

    const cmd = await getCmd('leverage');
    const output: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      output.push(args.join(' '));
    });

    await cmd.parseAsync(['-w', 'Bot-1', '-s', 'SOL', '-l', '3'], { from: 'user' });

    // Note: wallet name lookup is case-insensitive
    expect(mockUpdateLeverage).toHaveBeenCalledWith('test-token', {
      symbol: 'SOL',
      isCross: true,
      leverage: 3,
      subAccountId: 'w-sub1',
    });
    expect(output.join('\n')).toContain('3x');
    expect(output.join('\n')).toContain('SOL');

    logSpy.mockRestore();
  });

  it('should reject invalid symbol in non-interactive mode', async () => {
    mockListSubAccounts.mockResolvedValue({
      success: true, data: [WALLET_DEFAULT] as never,
    });
    vi.mocked(perpsApi.getAssetMeta).mockResolvedValue(ASSETS);

    const cmd = await getCmd('leverage');
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await cmd.parseAsync(['-s', 'INVALID', '-l', '2'], { from: 'user' });

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errSpy).toHaveBeenCalled();

    exitSpy.mockRestore();
    errSpy.mockRestore();
  });

  it('should reject leverage exceeding max for symbol', async () => {
    mockListSubAccounts.mockResolvedValue({
      success: true, data: [WALLET_DEFAULT] as never,
    });
    vi.mocked(perpsApi.getAssetMeta).mockResolvedValue(ASSETS);

    const cmd = await getCmd('leverage');
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    // SOL has maxLeverage: 20, so 100x should be rejected
    await cmd.parseAsync(['-s', 'SOL', '-l', '100'], { from: 'user' });

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errSpy).toHaveBeenCalled();

    exitSpy.mockRestore();
    errSpy.mockRestore();
  });

  it('should reject invalid leverage value', async () => {
    mockListSubAccounts.mockResolvedValue({
      success: true, data: [WALLET_DEFAULT] as never,
    });
    vi.mocked(perpsApi.getAssetMeta).mockResolvedValue(ASSETS);

    const cmd = await getCmd('leverage');
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await cmd.parseAsync(['-s', 'BTC', '-l', 'invalid'], { from: 'user' });

    expect(exitSpy).toHaveBeenCalledWith(1);

    exitSpy.mockRestore();
    errSpy.mockRestore();
  });

  it('should reject leverage below 1', async () => {
    mockListSubAccounts.mockResolvedValue({
      success: true, data: [WALLET_DEFAULT] as never,
    });
    vi.mocked(perpsApi.getAssetMeta).mockResolvedValue(ASSETS);

    const cmd = await getCmd('leverage');
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await cmd.parseAsync(['-s', 'BTC', '-l', '0'], { from: 'user' });

    expect(exitSpy).toHaveBeenCalledWith(1);

    exitSpy.mockRestore();
    errSpy.mockRestore();
  });

  it('should fall back to interactive mode when flags not provided', async () => {
    mockListSubAccounts.mockResolvedValue({
      success: true, data: [WALLET_DEFAULT] as never,
    });
    vi.mocked(perpsApi.getAssetMeta).mockResolvedValue(ASSETS);
    mockSelect.mockResolvedValueOnce('BTC' as never);
    mockNumber.mockResolvedValueOnce(10 as never);
    mockSelect.mockResolvedValueOnce(true as never);
    vi.mocked(perpsApi.updateLeverage).mockResolvedValue({ success: true, data: undefined });

    const cmd = await getCmd('leverage');
    const output: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      output.push(args.join(' '));
    });

    await cmd.parseAsync([], { from: 'user' });

    expect(mockSelect).toHaveBeenCalled();
    expect(mockNumber).toHaveBeenCalled();
    expect(output.join('\n')).toContain('10x');

    logSpy.mockRestore();
  });
});

// ─── confirmation gates (security hardening) ────────────────────────────

describe('perps confirmation gates', () => {
  const ASSETS = [
    { name: 'ETH', maxLeverage: 50, szDecimals: 4, markPx: 3500 },
  ];

  /** Fresh module graph per test: Commander options are singletons. */
  async function freshCmd(name: string) {
    const cmd = await getCmd(name);
    const utils = await import('../../src/utils.js');
    const touch = await import('../../src/touchid.js');
    return {
      cmd,
      txConfirm: vi.mocked(utils.requireTransactionConfirmation),
      touchId: vi.mocked(touch.requireTouchId),
    };
  }

  beforeEach(() => {
    vi.resetModules();
    mockRequireAuth.mockReturnValue({ accessToken: 'test-token' });
    mockListSubAccounts.mockResolvedValue({ success: true, data: [WALLET_DEFAULT] as never });
    mockGetAssetMeta.mockResolvedValue(ASSETS);
    mockUpdateLeverage.mockResolvedValue({ success: true, data: undefined });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.mocked(perpsApi.getPerpsAddress).mockResolvedValue('0xAAA');
    vi.mocked(perpsApi.getUserLeverage).mockResolvedValue([{ coin: 'ETH', leverageValue: 5, leverageType: 'cross', maxLeverage: 50 }] as never);
  });

  it('leverage: asks for transaction confirmation and Touch ID before updating', async () => {
    const { cmd, txConfirm, touchId } = await freshCmd('leverage');
    await cmd.parseAsync(['-s', 'ETH', '-l', '5'], { from: 'user' });

    expect(txConfirm).toHaveBeenCalledOnce();
    const [desc, , details] = txConfirm.mock.calls[0];
    expect(desc).toContain('5x');
    expect(details?.extra).toEqual(expect.arrayContaining([['Margin', 'Cross'], ['Symbol', 'ETH']]));
    expect(touchId).toHaveBeenCalledOnce();
    expect(txConfirm.mock.invocationCallOrder[0]).toBeLessThan(mockUpdateLeverage.mock.invocationCallOrder[0]);
  });

  it('leverage: does not update when the confirmation is declined', async () => {
    const { cmd, txConfirm } = await freshCmd('leverage');
    txConfirm.mockRejectedValueOnce(new Error('cancelled'));
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('exit'); }) as never);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(cmd.parseAsync(['-s', 'ETH', '-l', '5'], { from: 'user' })).rejects.toThrow('exit');
    expect(mockUpdateLeverage).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });

  it('leverage: -y skips the confirmation prompt but still runs Touch ID', async () => {
    const { cmd, txConfirm, touchId } = await freshCmd('leverage');
    await cmd.parseAsync(['-s', 'ETH', '-l', '5', '-y'], { from: 'user' });

    expect(txConfirm).not.toHaveBeenCalled();
    expect(touchId).toHaveBeenCalledOnce();
    expect(mockUpdateLeverage).toHaveBeenCalled();
  });

  it('leverage: --margin isolated is honoured', async () => {
    const { cmd } = await freshCmd('leverage');
    await cmd.parseAsync(['-s', 'ETH', '-l', '3', '--margin', 'isolated'], { from: 'user' });

    expect(mockUpdateLeverage).toHaveBeenCalledWith('test-token', expect.objectContaining({ isCross: false, leverage: 3 }));
  });

  it('leverage: keeps an isolated position isolated without --margin (M-469)', async () => {
    vi.mocked(perpsApi.getUserLeverage).mockResolvedValue([{ coin: 'ETH', leverageValue: 3, leverageType: 'isolated', maxLeverage: 50 }] as never);
    const { cmd } = await freshCmd('leverage');
    await cmd.parseAsync(['-s', 'ETH', '-l', '5', '-y'], { from: 'user' });

    expect(mockUpdateLeverage).toHaveBeenCalledWith('test-token', expect.objectContaining({ isCross: false, leverage: 5 }));
  });

  it('leverage: without an open position, -s/-l without --margin still defaults to cross', async () => {
    vi.mocked(perpsApi.getUserLeverage).mockResolvedValue([] as never); // no ETH position
    const { cmd, txConfirm } = await freshCmd('leverage');
    await cmd.parseAsync(['-s', 'ETH', '-l', '5'], { from: 'user' });

    expect(txConfirm.mock.calls[0][2]?.extra).toContainEqual(['Margin', 'Cross']);
    expect(mockUpdateLeverage).toHaveBeenCalledWith('test-token', expect.objectContaining({ isCross: true, leverage: 5 }));
  });

  it('leverage: when the wallet cannot be read, non-interactive use without --margin fails (M-469)', async () => {
    vi.mocked(perpsApi.getPerpsAddress).mockResolvedValue(null as never); // wallet unreadable
    const { cmd } = await freshCmd('leverage');
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('exit'); }) as never);
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...a) => { errors.push(a.join(' ')); });

    await expect(cmd.parseAsync(['-s', 'ETH', '-l', '5', '-y'], { from: 'user' })).rejects.toThrow('exit');
    expect(errors.join('\n')).toMatch(/Pass --margin cross or --margin isolated/);
    expect(mockUpdateLeverage).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });

  it('leverage: an explicit --margin that changes the mode shows "Isolated → Cross"', async () => {
    vi.mocked(perpsApi.getUserLeverage).mockResolvedValue([{ coin: 'ETH', leverageValue: 3, leverageType: 'isolated', maxLeverage: 50 }] as never);
    const { cmd, txConfirm } = await freshCmd('leverage');
    await cmd.parseAsync(['-s', 'ETH', '-l', '5', '--margin', 'cross'], { from: 'user' });

    expect(txConfirm.mock.calls[0][2]?.extra).toContainEqual(['Margin', 'Isolated → Cross']);
    expect(mockUpdateLeverage).toHaveBeenCalledWith('test-token', expect.objectContaining({ isCross: true }));
  });

  it('leverage: a sub-wallet\'s mode is read from that wallet, never the default one', async () => {
    mockListSubAccounts.mockResolvedValue({ success: true, data: [WALLET_DEFAULT, WALLET_SUB1] as never });
    vi.mocked(perpsApi.getUserLeverage).mockImplementation(async (addr: string) => (addr === '0xBBB'
      ? [{ coin: 'ETH', leverageValue: 3, leverageType: 'isolated', maxLeverage: 50 }]
      : [{ coin: 'ETH', leverageValue: 20, leverageType: 'cross', maxLeverage: 50 }]) as never);
    const { cmd } = await freshCmd('leverage');
    await cmd.parseAsync(['-w', 'Bot-1', '-s', 'ETH', '-l', '5', '-y'], { from: 'user' });

    expect(mockUpdateLeverage).toHaveBeenCalledWith('test-token', expect.objectContaining({ isCross: false, subAccountId: 'w-sub1' }));
  });

  it('leverage: rejects an invalid --margin value', async () => {
    const { cmd } = await freshCmd('leverage');
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('exit'); }) as never);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(cmd.parseAsync(['-s', 'ETH', '-l', '3', '--margin', 'portfolio'], { from: 'user' })).rejects.toThrow('exit');
    expect(mockUpdateLeverage).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });

  it('autopilot: turning ON requires confirmation + Touch ID before enableStrategy', async () => {
    mockGetSupportedSymbols.mockResolvedValue({ success: true, data: ['BTC'] as never });
    vi.mocked(perpsApi.getPerformanceMetrics).mockResolvedValue({ success: true, data: {} });
    mockGetStrategies.mockResolvedValue({
      success: true,
      data: [{ _id: 'strat1', name: 'Alpha', status: 'disabled', symbols: ['BTC'], subAccountId: 'w-default' }] as never,
    });
    mockSelect.mockResolvedValueOnce('on' as never).mockResolvedValueOnce('back' as never);
    mockEnableStrategy.mockResolvedValue({ success: true, data: {} });

    const { cmd, txConfirm, touchId } = await freshCmd('autopilot');
    await cmd.parseAsync([], { from: 'user' });

    expect(txConfirm).toHaveBeenCalledOnce();
    expect(touchId).toHaveBeenCalledOnce();
    expect(txConfirm.mock.invocationCallOrder[0]).toBeLessThan(mockEnableStrategy.mock.invocationCallOrder[0]);
  });

  it('autopilot: creating a strategy requires confirmation before createStrategy', async () => {
    mockGetSupportedSymbols.mockResolvedValue({ success: true, data: ['BTC', 'ETH'] as never });
    mockGetStrategies.mockResolvedValue({ success: true, data: [] as never });
    mockSelect.mockResolvedValueOnce('create' as never);
    mockInput.mockResolvedValueOnce('BTC').mockResolvedValueOnce('{}');
    mockCreateStrategy.mockResolvedValue({ success: true, data: {} });

    const { cmd, txConfirm } = await freshCmd('autopilot');
    await cmd.parseAsync([], { from: 'user' });

    expect(txConfirm).toHaveBeenCalledOnce();
    expect(txConfirm.mock.invocationCallOrder[0]).toBeLessThan(mockCreateStrategy.mock.invocationCallOrder[0]);
  });

  it('withdraw: rejects an invalid --to address before any API call', async () => {
    const { cmd } = await freshCmd('withdraw');
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('exit'); }) as never);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(cmd.parseAsync(['-a', '10', '--to', 'not-an-address'], { from: 'user' })).rejects.toThrow('exit');
    expect(vi.mocked(perpsApi.withdraw)).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });

  it('withdraw: single confirmation showing the full destination, even with -y', async () => {
    vi.mocked(perpsApi.withdraw).mockResolvedValue({ success: true, data: {} });
    const dest = '0x1234567890abcdef1234567890abcdef12345678';
    const { cmd, txConfirm } = await freshCmd('withdraw');
    await cmd.parseAsync(['-a', '10', '--to', dest, '-y'], { from: 'user' });

    expect(mockConfirm).not.toHaveBeenCalled();
    expect(txConfirm).toHaveBeenCalledOnce();
    expect(txConfirm.mock.calls[0][2]?.destination).toBe(dest);
  });

  it('deposit: no default-yes pre-prompt — only the transaction confirmation', async () => {
    vi.mocked(perpsApi.deposit).mockResolvedValue({ success: true, data: {} });
    const { cmd, txConfirm } = await freshCmd('deposit');
    await cmd.parseAsync(['-a', '10'], { from: 'user' });

    expect(mockConfirm).not.toHaveBeenCalled();
    expect(txConfirm).toHaveBeenCalledOnce();
  });
});

describe('perps order input validation', () => {
  it('rejects a non-numeric --size before any API call', async () => {
    vi.resetModules();
    const cmd = await getCmd('order');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('exit'); }) as never);

    await expect(cmd.parseAsync(['-S', 'long', '-s', 'ETH', '-z', 'lots', '-y'], { from: 'user' })).rejects.toThrow('exit');
    expect(mockListSubAccounts).not.toHaveBeenCalled();
    expect(vi.mocked(perpsApi.placeOrders)).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });
});

// ─── perps ask quick order (AI output bounded by market data) ───────────

describe('buildQuickOrderPlan', () => {
  const META = { markPx: 3500, szDecimals: 4 };

  it('refuses when the live price is unavailable', async () => {
    const { buildQuickOrderPlan } = await import('../../src/commands/perps.js');
    expect(buildQuickOrderPlan({ entryPrice: 3500, size: 1 }, undefined, 1000, 10)).toHaveProperty('error');
    expect(buildQuickOrderPlan({ entryPrice: 3500, size: 1 }, { markPx: 0 }, 1000, 10)).toHaveProperty('error');
  });

  it('refuses when the AI entry is more than 2% from the live price', async () => {
    const { buildQuickOrderPlan } = await import('../../src/commands/perps.js');
    const res = buildQuickOrderPlan({ entryPrice: 3700, size: 1 }, META, 1000, 10);
    expect(res).toHaveProperty('error');
    expect((res as { error: string }).error).toMatch(/5\.7% away/);
  });

  it('caps an oversized AI size at margin × leverage / price and floors to size decimals', async () => {
    const { buildQuickOrderPlan } = await import('../../src/commands/perps.js');
    expect(buildQuickOrderPlan({ entryPrice: 3510, size: 100 }, META, 1000, 10))
      .toEqual({ markPx: 3500, size: 2.8571, capped: true });
  });

  it('refuses an order worth less than the $10 Hyperliquid minimum', async () => {
    const { buildQuickOrderPlan } = await import('../../src/commands/perps.js');
    const res = buildQuickOrderPlan({ entryPrice: 3500, size: 0.002 }, META, 1000, 10);
    expect((res as { error: string }).error).toMatch(/below Hyperliquid's \$10 minimum/);
  });

  it('keeps a smaller AI size', async () => {
    const { buildQuickOrderPlan } = await import('../../src/commands/perps.js');
    expect(buildQuickOrderPlan({ entryPrice: 3490, size: 0.5 }, META, 1000, 10))
      .toEqual({ markPx: 3500, size: 0.5, capped: false });
  });
});

describe('perps ask quick order', () => {
  beforeEach(() => {
    vi.resetModules();
    mockRequireAuth.mockReturnValue({ accessToken: 'test-token' });
    mockListSubAccounts.mockResolvedValue({ success: true, data: [WALLET_DEFAULT] as never });
    mockGetStrategies.mockResolvedValue({ success: true, data: [] as never });
    mockGetAssetMeta.mockResolvedValue([{ name: 'ETH', maxLeverage: 50, szDecimals: 4, markPx: 3500 }]);
    vi.mocked(perpsApi.getUserLeverage).mockResolvedValue([]);
    vi.mocked(perpsApi.placeOrders).mockResolvedValue({ success: true, data: {} as never });
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  function answerPrompts() {
    mockSelect.mockResolvedValueOnce('ETH' as never).mockResolvedValueOnce('day-trading' as never);
    mockInput.mockResolvedValueOnce('1000').mockResolvedValueOnce('10');
  }

  it('places a market order bounded by the live price and the user margin × leverage', async () => {
    answerPrompts();
    vi.mocked(perpsApi.priceAnalysis).mockResolvedValue({
      success: true, data: { recommendation: 'long', entryPrice: 3510, size: 100 } as never,
    });
    mockConfirm.mockResolvedValueOnce(true as never);

    const cmd = await getCmd('ask');
    const utils = await import('../../src/utils.js');
    await cmd.parseAsync([], { from: 'user' });

    expect(vi.mocked(perpsApi.placeOrders)).toHaveBeenCalledOnce();
    const order = vi.mocked(perpsApi.placeOrders).mock.calls[0][1].orders[0];
    expect(order).toMatchObject({ a: 'ETH', b: true, s: '2.8571', p: '3535' });
    expect(order.t).toEqual({ limit: { tif: 'Ioc' } });
    expect(vi.mocked(utils.requireTransactionConfirmation)).toHaveBeenCalledOnce();
  });

  it('does not offer the quick order when the AI entry is far from the market', async () => {
    answerPrompts();
    vi.mocked(perpsApi.priceAnalysis).mockResolvedValue({
      success: true, data: { recommendation: 'short', entryPrice: 5000 } as never,
    });

    const cmd = await getCmd('ask');
    await cmd.parseAsync([], { from: 'user' });

    expect(mockConfirm).not.toHaveBeenCalled();
    expect(vi.mocked(perpsApi.placeOrders)).not.toHaveBeenCalled();
  });
});

// ─── close / order / sweep execution fixes (M-172, PR #13) ──────────────

describe('perps close / order execution', () => {
  // Hyperliquid raw clearinghouse shape, as returned for sub-accounts
  const HL_RAW_SUMMARY = {
    marginSummary: { accountValue: '1200', totalNtlPos: '1750', totalMarginUsed: '175' },
    withdrawable: '1000',
    assetPositions: [
      { type: 'oneWay', position: { coin: 'ETH', szi: '0.5', entryPx: '3400', unrealizedPnl: '50', leverage: { type: 'cross', value: 10 } } },
    ],
  };

  beforeEach(() => {
    vi.resetModules();
    mockRequireAuth.mockReturnValue({ accessToken: 'test-token' });
    mockListSubAccounts.mockResolvedValue({ success: true, data: [WALLET_DEFAULT] as never });
    mockGetAssetMeta.mockResolvedValue([{ name: 'ETH', maxLeverage: 50, szDecimals: 4, markPx: 3500 }]);
    vi.mocked(perpsApi.getAccountSummary).mockResolvedValue({ success: true, data: HL_RAW_SUMMARY as never });
    vi.mocked(perpsApi.getSubAccountSummary).mockResolvedValue({ success: true, data: HL_RAW_SUMMARY as never });
    vi.mocked(perpsApi.placeOrders).mockResolvedValue({ success: true, data: {} as never });
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('close: finds positions in the raw assetPositions shape and sends a reduce-only IOC order', async () => {
    const cmd = await getCmd('close');
    await cmd.parseAsync(['-s', 'ETH', '-y'], { from: 'user' });

    expect(vi.mocked(perpsApi.placeOrders)).toHaveBeenCalledOnce();
    const order = vi.mocked(perpsApi.placeOrders).mock.calls[0][1].orders[0];
    // Closing a long = sell, reduce-only, bounded 1% below mark, immediate-or-cancel
    // No trailing zero: "3465.0" would change the signed payload and be rejected
    expect(order).toMatchObject({ a: 'ETH', b: false, r: true, s: '0.5', p: '3465' });
    expect(order.t).toEqual({ limit: { tif: 'Ioc' } });
  });

  it('order: a market order is sent as an IOC limit order, not a TP/SL trigger', async () => {
    const cmd = await getCmd('order');
    await cmd.parseAsync(['-S', 'long', '-s', 'ETH', '-z', '0.1', '-y'], { from: 'user' });

    const order = vi.mocked(perpsApi.placeOrders).mock.calls[0][1].orders[0];
    expect(order).toMatchObject({ a: 'ETH', b: true, s: '0.1', p: '3535' });
    expect(order.t).toEqual({ limit: { tif: 'Ioc' } });
  });

  it('order: --tpsl is rejected instead of silently becoming a market fill', async () => {
    const cmd = await getCmd('order');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('exit'); }) as never);

    await expect(cmd.parseAsync(['-S', 'short', '-s', 'ETH', '-z', '0.1', '--tpsl', 'sl', '-y'], { from: 'user' }))
      .rejects.toThrow('exit');
    expect(vi.mocked(perpsApi.placeOrders)).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });

  const STOP_ORDER = {
    coin: 'ETH', side: 'A', limitPx: '3000', sz: '0.5', oid: 42, timestamp: 1,
    orderType: 'Stop Market', reduceOnly: true, isTrigger: true, triggerPx: '3050',
  };

  it('cancel: uses transaction confirmation and Touch ID, and warns when the order protects a position (M-316)', async () => {
    vi.mocked(perpsApi.getPerpsAddress).mockResolvedValue('0xAAA');
    vi.mocked(perpsApi.getOpenOrders).mockResolvedValue([STOP_ORDER] as never);
    mockSelect.mockImplementationOnce((async (cfg: { choices: { value: unknown }[] }) => cfg.choices[0].value) as never);
    vi.mocked(perpsApi.cancelOrders).mockResolvedValue({ success: true, data: {} as never });
    const logs: string[] = [];
    vi.mocked(console.log).mockImplementation((...a) => { logs.push(a.join(' ')); });

    const cmd = await getCmd('cancel');
    const utils = await import('../../src/utils.js');
    const touch = await import('../../src/touchid.js');
    await cmd.parseAsync([], { from: 'user' });

    expect(logs.join('\n')).toContain('protects an open ETH position');
    const txConfirm = vi.mocked(utils.requireTransactionConfirmation);
    expect(txConfirm).toHaveBeenCalledOnce();
    expect(txConfirm.mock.calls[0][2]?.extra).toContainEqual(['Order type', 'Stop Market · reduce-only · trigger $3,050']);
    expect(mockConfirm).not.toHaveBeenCalled(); // single confirmation
    const cancel = vi.mocked(perpsApi.cancelOrders);
    expect(cancel).toHaveBeenCalledWith('test-token', expect.objectContaining({ cancels: [{ a: 'ETH', o: 42 }] }));
    expect(vi.mocked(touch.requireTouchId).mock.invocationCallOrder[0]).toBeLessThan(cancel.mock.invocationCallOrder[0]);
  });

  it('cancel -y skips the confirmation prompt but never Touch ID', async () => {
    vi.mocked(perpsApi.getPerpsAddress).mockResolvedValue('0xAAA');
    vi.mocked(perpsApi.getOpenOrders).mockResolvedValue([STOP_ORDER] as never);
    mockSelect.mockImplementationOnce((async (cfg: { choices: { value: unknown }[] }) => cfg.choices[0].value) as never);
    vi.mocked(perpsApi.cancelOrders).mockResolvedValue({ success: true, data: {} as never });

    const cmd = await getCmd('cancel');
    const utils = await import('../../src/utils.js');
    const touch = await import('../../src/touchid.js');
    await cmd.parseAsync(['-y'], { from: 'user' });

    expect(vi.mocked(utils.requireTransactionConfirmation)).not.toHaveBeenCalled();
    expect(vi.mocked(touch.requireTouchId)).toHaveBeenCalledOnce();
  });

  it('order: a sub-wallet order shows that wallet\'s leverage, not the default wallet\'s', async () => {
    mockListSubAccounts.mockResolvedValue({ success: true, data: [WALLET_DEFAULT, WALLET_SUB1] as never });
    vi.mocked(perpsApi.getUserLeverage).mockImplementation(async (addr: string) => (addr === '0xBBB'
      ? [{ coin: 'ETH', leverageValue: 3, leverageType: 'isolated' }]
      : [{ coin: 'ETH', leverageValue: 20, leverageType: 'cross' }]) as never);

    const cmd = await getCmd('order');
    const utils = await import('../../src/utils.js');
    await cmd.parseAsync(['-w', 'Bot-1', '-S', 'long', '-s', 'ETH', '-z', '0.1'], { from: 'user' });

    expect(vi.mocked(perpsApi.getUserLeverage)).toHaveBeenCalledWith('0xBBB');
    expect(vi.mocked(perpsApi.getUserLeverage)).not.toHaveBeenCalledWith('0xAAA');
    expect(vi.mocked(perpsApi.getPerpsAddress)).not.toHaveBeenCalled();
    const details = vi.mocked(utils.requireTransactionConfirmation).mock.calls[0][2];
    expect(details?.extra).toContainEqual(['Leverage', '3x (isolated)']);
    expect(details?.extra).toContainEqual(['Wallet', 'Bot-1']);
  });

  it('order: a sub-wallet without an address in the list is read from its own summary (1a2584fe46293dfb)', async () => {
    const SUB_NO_ADDR = { ...WALLET_SUB1, address: undefined };
    mockListSubAccounts.mockResolvedValue({ success: true, data: [WALLET_DEFAULT, SUB_NO_ADDR] as never });
    mockGetSubAccountSummary.mockImplementation(async (_t: string, id: string) => ({
      success: true,
      data: id === 'w-sub1'
        ? { marginSummary: { accountValue: '300' }, assetPositions: [{ position: { coin: 'ETH', szi: '0.5', leverage: { type: 'isolated', value: 4 }, maxLeverage: 25 } }] }
        : { marginSummary: { accountValue: '1000' }, assetPositions: [] },
    }) as never);
    vi.mocked(perpsApi.getUserLeverage).mockResolvedValue([{ coin: 'ETH', leverageValue: 20, leverageType: 'cross' }] as never);

    const cmd = await getCmd('order');
    const utils = await import('../../src/utils.js');
    await cmd.parseAsync(['-w', 'Bot-1', '-S', 'long', '-s', 'ETH', '-z', '0.1'], { from: 'user' });

    expect(vi.mocked(perpsApi.getUserLeverage)).not.toHaveBeenCalled(); // never the default wallet
    expect(vi.mocked(perpsApi.getPerpsAddress)).not.toHaveBeenCalled();
    const details = vi.mocked(utils.requireTransactionConfirmation).mock.calls[0][2];
    expect(details?.extra).toContainEqual(['Leverage', '4x (isolated)']);
  });

  it('order: says plainly when a sub-wallet\'s leverage cannot be read', async () => {
    const SUB_NO_ADDR = { ...WALLET_SUB1, address: undefined };
    mockListSubAccounts.mockResolvedValue({ success: true, data: [WALLET_DEFAULT, SUB_NO_ADDR] as never });
    mockGetSubAccountSummary.mockResolvedValue({ success: false, error: { code: 500, message: 'down' } } as never);

    const cmd = await getCmd('order');
    const utils = await import('../../src/utils.js');
    await cmd.parseAsync(['-w', 'Bot-1', '-S', 'long', '-s', 'ETH', '-z', '0.1'], { from: 'user' });

    expect(vi.mocked(perpsApi.getUserLeverage)).not.toHaveBeenCalled();
    const details = vi.mocked(utils.requireTransactionConfirmation).mock.calls[0][2];
    expect(details?.extra).toContainEqual(['Leverage', "unknown (could not read this wallet's leverage)"]);
  });

  // Hyperliquid answers status "ok" even when an individual order is rejected
  const hlOrderRes = (statuses: unknown[]) => ({
    success: true, data: { status: 'ok', response: { type: 'order', data: { statuses } } } as never,
  });
  const IOC_NO_FILL = 'Order could not immediately match against any resting orders. asset=1';

  function captureOutput() {
    const logs: string[] = [];
    const errors: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a) => { logs.push(a.join(' ')); });
    vi.spyOn(console, 'error').mockImplementation((...a) => { errors.push(a.join(' ')); });
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('exit'); }) as never);
    return { logs, errors, exitSpy };
  }

  it('order: reports the fill size and price returned by Hyperliquid', async () => {
    vi.mocked(perpsApi.placeOrders).mockResolvedValue(hlOrderRes([{ filled: { totalSz: '0.1', avgPx: '3501.2', oid: 1 } }]));
    const { logs, exitSpy } = captureOutput();

    const cmd = await getCmd('order');
    await cmd.parseAsync(['-S', 'long', '-s', 'ETH', '-z', '0.1', '-y'], { from: 'user' });

    expect(logs.join('\n')).toContain('Filled 0.1 ETH @ $3501.2');
    exitSpy.mockRestore();
  });

  it('order: an IOC order that finds no liquidity fails instead of saying "submitted"', async () => {
    vi.mocked(perpsApi.placeOrders).mockResolvedValue(hlOrderRes([{ error: IOC_NO_FILL }]));
    const { logs, errors, exitSpy } = captureOutput();

    const cmd = await getCmd('order');
    await expect(cmd.parseAsync(['-S', 'long', '-s', 'ETH', '-z', '0.1', '-y'], { from: 'user' })).rejects.toThrow('exit');

    expect(errors.join('\n')).toContain(`Hyperliquid rejected the order: ${IOC_NO_FILL}`);
    expect(logs.join('\n')).not.toMatch(/submitted|Filled/);
    exitSpy.mockRestore();
  });

  it('order: warns when an IOC order is only partly filled', async () => {
    vi.mocked(perpsApi.placeOrders).mockResolvedValue(hlOrderRes([{ filled: { totalSz: '0.04', avgPx: '3501', oid: 1 } }]));
    const { logs, exitSpy } = captureOutput();

    const cmd = await getCmd('order');
    await cmd.parseAsync(['-S', 'long', '-s', 'ETH', '-z', '0.1', '-y'], { from: 'user' });

    expect(logs.join('\n')).toContain('Only 0.04 of 0.1 filled');
    exitSpy.mockRestore();
  });

  it('order: BTC above $100k is priced without exponent notation', async () => {
    mockGetAssetMeta.mockResolvedValue([{ name: 'BTC', maxLeverage: 40, szDecimals: 5, markPx: 101000 }]);
    const cmd = await getCmd('order');
    await cmd.parseAsync(['-S', 'long', '-s', 'BTC', '-z', '0.00020', '-y'], { from: 'user' });

    const order = vi.mocked(perpsApi.placeOrders).mock.calls[0][1].orders[0];
    // (101000 * 1.01).toPrecision(5) would be "1.0201e+5"
    expect(order).toMatchObject({ a: 'BTC', b: true, p: '102010', s: '0.0002' });
  });

  it('order: rejects a size with more decimals than the asset allows, before submitting', async () => {
    const { errors, exitSpy } = captureOutput();
    const cmd = await getCmd('order');
    await expect(cmd.parseAsync(['-S', 'long', '-s', 'ETH', '-z', '0.12345', '-y'], { from: 'user' })).rejects.toThrow('exit');

    expect(errors.join('\n')).toContain('Size 0.12345 has more than 4 decimal place(s) for ETH');
    expect(vi.mocked(perpsApi.placeOrders)).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });

  it('order: rejects orders under the $10 minimum, before submitting', async () => {
    const { errors, exitSpy } = captureOutput();
    const cmd = await getCmd('order');
    await expect(cmd.parseAsync(['-S', 'long', '-s', 'ETH', '-z', '0.002', '-y'], { from: 'user' })).rejects.toThrow('exit');

    expect(errors.join('\n')).toContain("below Hyperliquid's $10 minimum");
    expect(vi.mocked(perpsApi.placeOrders)).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });

  it('order: a limit price off the tick grid is rejected with the nearest valid price', async () => {
    mockGetAssetMeta.mockResolvedValue([{ name: 'BTC', maxLeverage: 40, szDecimals: 5, markPx: 97000 }]);
    const { errors, exitSpy } = captureOutput();
    const cmd = await getCmd('order');
    await expect(cmd.parseAsync(['-S', 'long', '-s', 'BTC', '-T', 'limit', '-p', '97000.55', '-z', '0.001', '-y'], { from: 'user' }))
      .rejects.toThrow('exit');

    expect(errors.join('\n')).toContain('Price 97000.55 has more than 1 decimal place(s) for BTC on Hyperliquid (nearest valid: 97001)');
    expect(vi.mocked(perpsApi.placeOrders)).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });

  it('order: a valid limit price is sent without trailing zeros', async () => {
    const cmd = await getCmd('order');
    await cmd.parseAsync(['-S', 'long', '-s', 'ETH', '-T', 'limit', '-p', '3400.50', '-z', '0.0100', '-y'], { from: 'user' });

    const order = vi.mocked(perpsApi.placeOrders).mock.calls[0][1].orders[0];
    expect(order).toMatchObject({ p: '3400.5', s: '0.01' });
    expect(order.t).toEqual({ limit: { tif: 'Gtc' } });
  });

  it('close: a rejected close is reported as a failure and exits non-zero', async () => {
    vi.mocked(perpsApi.placeOrders).mockResolvedValue(hlOrderRes([{ error: IOC_NO_FILL }]));
    const { logs, exitSpy } = captureOutput();

    const cmd = await getCmd('close');
    await cmd.parseAsync(['-s', 'ETH', '-y'], { from: 'user' });

    const out = logs.join('\n');
    expect(out).toContain('Failed to close 1 position(s)');
    expect(out).toContain(IOC_NO_FILL);
    expect(out).not.toContain('Closed 1 position(s)');
    expect(process.exitCode).toBe(1);
    process.exitCode = 0;
    exitSpy.mockRestore();
  });

  // ── Autopilot lock on manual close / leverage / order (1a2425893f727f25) ──
  const ACTIVE_AP = { success: true, data: [{ _id: 'ap1', name: 'Trend', status: 'active', symbols: ['ETH'], subAccountId: 'w-default' }] as never };

  for (const [name, args] of [
    ['close --all', ['close', '--all', '-y']],
    ['close --symbol', ['close', '-s', 'ETH', '-y']],
    ['leverage', ['leverage', '-s', 'ETH', '-l', '3', '-y']],
    ['order', ['order', '-S', 'long', '-s', 'ETH', '-z', '0.1', '-y']],
  ] as const) {
    it(`${name}: refused while autopilot trades the wallet, exits non-zero`, async () => {
      mockGetStrategies.mockResolvedValue(ACTIVE_AP);
      const { errors, exitSpy } = captureOutput();

      const cmd = await getCmd(args[0]);
      await expect(cmd.parseAsync(args.slice(1) as string[], { from: 'user' })).rejects.toThrow('exit');

      expect(errors.join('\n')).toMatch(/Autopilot "Trend" is ON.*Turn off autopilot first/s);
      expect(vi.mocked(perpsApi.placeOrders)).not.toHaveBeenCalled();
      expect(mockUpdateLeverage).not.toHaveBeenCalled();
      exitSpy.mockRestore();
    });
  }

  it('close: fails closed when the autopilot status cannot be read', async () => {
    mockGetStrategies.mockResolvedValue({ success: false, error: { code: 500, message: 'down' } });
    const { errors, exitSpy } = captureOutput();

    const cmd = await getCmd('close');
    await expect(cmd.parseAsync(['--all', '-y'], { from: 'user' })).rejects.toThrow('exit');

    expect(errors.join('\n')).toMatch(/Could not check whether autopilot is on/);
    expect(vi.mocked(perpsApi.placeOrders)).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });

  it('close: autopilot on another wallet does not block this one', async () => {
    mockGetStrategies.mockResolvedValue({ success: true, data: [{ _id: 'ap2', status: 'active', symbols: ['BTC'], subAccountId: 'w-sub1' }] as never });
    captureOutput();

    const cmd = await getCmd('close');
    await cmd.parseAsync(['-s', 'ETH', '-y'], { from: 'user' });

    expect(vi.mocked(perpsApi.placeOrders)).toHaveBeenCalledOnce();
  });

  // ── Confirmations name the wallet (1a2586073e908681) ─────────────────
  const confirmText = async (callIdx = 0) => {
    const utils = await import('../../src/utils.js');
    const call = vi.mocked(utils.requireTransactionConfirmation).mock.calls[callIdx];
    return [call[0], ...((call[2]?.extra ?? []) as [string, string][]).map(([k, v]) => `${k}: ${v}`)].join('\n');
  };

  it('close --symbol: the confirmation shows the wallet and the position', async () => {
    vi.mocked(perpsApi.placeOrders).mockResolvedValue(hlOrderRes([{ filled: { totalSz: '0.5', avgPx: '3466', oid: 1 } }]));
    captureOutput();

    const cmd = await getCmd('close');
    cmd.setOptionValue('yes', undefined);
    await cmd.parseAsync(['-s', 'ETH'], { from: 'user' });

    const text = await confirmText();
    expect(text).toMatch(/Wallet: Main \(default\)/);
    expect(text).toMatch(/Position 1: ETH LONG 0\.5/);
    expect(text).toMatch(/on Main \(default\)/);
  });

  it('close --all: the confirmation shows the wallet', async () => {
    vi.mocked(perpsApi.placeOrders).mockResolvedValue(hlOrderRes([{ filled: { totalSz: '0.5', avgPx: '3466', oid: 1 } }]));
    captureOutput();

    const cmd = await getCmd('close');
    cmd.setOptionValue('yes', undefined);
    await cmd.parseAsync(['--all'], { from: 'user' });

    expect(await confirmText()).toMatch(/Wallet: Main \(default\)/);
  });

  it('close: a partial fill is not reported as closed', async () => {
    vi.mocked(perpsApi.placeOrders).mockResolvedValue(hlOrderRes([{ filled: { totalSz: '0.2', avgPx: '3466', oid: 1 } }]));
    const { logs, exitSpy } = captureOutput();

    const cmd = await getCmd('close');
    await cmd.parseAsync(['-s', 'ETH', '-y'], { from: 'user' });

    expect(logs.join('\n')).toContain('only 0.2 of 0.5 filled; part of the position is still open');
    expect(process.exitCode).toBe(1);
    process.exitCode = 0;
    exitSpy.mockRestore();
  });

  it('close: a full fill is reported as closed', async () => {
    vi.mocked(perpsApi.placeOrders).mockResolvedValue(hlOrderRes([{ filled: { totalSz: '0.5', avgPx: '3466', oid: 1 } }]));
    const { logs, exitSpy } = captureOutput();

    const cmd = await getCmd('close');
    await cmd.parseAsync(['-s', 'ETH', '-y'], { from: 'user' });

    expect(logs.join('\n')).toContain('Closed 1 position(s)');
    expect(process.exitCode ?? 0).toBe(0);
    exitSpy.mockRestore();
  });

  it('sweep: uses the live withdrawable balance, not the cached wallet equity', async () => {
    mockListSubAccounts.mockResolvedValue({ success: true, data: [WALLET_DEFAULT, WALLET_SUB1] as never });
    mockGetStrategies.mockResolvedValue({ success: true, data: [] as never });
    // Cached list says 300 equity, but live summary: all equity is margin, nothing withdrawable
    vi.mocked(perpsApi.getSubAccountSummary).mockResolvedValue({
      success: true,
      data: { marginSummary: { accountValue: '300', totalNtlPos: '0', totalMarginUsed: '300' }, withdrawable: '0', assetPositions: [] } as never,
    });
    mockSelect.mockResolvedValueOnce(WALLET_SUB1 as never);
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a) => { logs.push(a.join(' ')); });

    const cmd = await getCmd('sweep');
    await cmd.parseAsync(['-y'], { from: 'user' });

    expect(mockSweepFunds).not.toHaveBeenCalled();
    expect(logs.join('\n')).toContain('nothing withdrawable');
  });
});
