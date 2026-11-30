/**
 * Tests for `minara config`: lowering a protection (Touch ID / transaction
 * confirmation) must be approved with Touch ID when it is active on a Mac
 * (M-250 / M-254 / M-278).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const configState: { baseUrl: string; touchId?: boolean; confirmBeforeTransaction?: boolean } = {
  baseUrl: 'https://api.minara.ai',
};
const saveConfig = vi.fn();
vi.mock('../../src/config.js', () => ({
  loadConfig: () => ({ ...configState }),
  saveConfig: (c: unknown) => saveConfig(c),
  getMinaraDir: () => '/tmp/minara-test',
  DEFAULT_BASE_URL: 'https://api.minara.ai',
}));

const requireTouchId = vi.fn();
vi.mock('../../src/touchid.js', () => ({
  isTouchIdAvailable: () => true,
  requireTouchId: () => requireTouchId(),
}));

const platformState = { value: 'darwin' as NodeJS.Platform };
vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof import('node:os')>('node:os');
  return { ...actual, platform: () => platformState.value };
});

vi.mock('@inquirer/prompts', () => ({
  select: vi.fn(),
  confirm: vi.fn(),
  input: vi.fn(),
}));

import { select, confirm } from '@inquirer/prompts';

const mockSelect = vi.mocked(select);
const mockConfirm = vi.mocked(confirm);

async function runConfig(choice: 'touchId' | 'confirmTx') {
  vi.resetModules();
  mockSelect.mockResolvedValueOnce(choice as never);
  mockConfirm.mockResolvedValueOnce(true as never); // "Disable it?" → yes
  const { configCommand } = await import('../../src/commands/config.js');
  await configCommand.parseAsync([], { from: 'user' });
}

beforeEach(() => {
  vi.clearAllMocks();
  configState.touchId = undefined;
  configState.confirmBeforeTransaction = undefined;
  platformState.value = 'darwin';
  requireTouchId.mockResolvedValue(undefined);
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('minara config — lowering protections', () => {
  it('requires Touch ID before disabling Touch ID on macOS', async () => {
    configState.touchId = true;
    await runConfig('touchId');
    expect(requireTouchId).toHaveBeenCalledOnce();
    expect(requireTouchId.mock.invocationCallOrder[0]).toBeLessThan(saveConfig.mock.invocationCallOrder[0]);
    expect(saveConfig).toHaveBeenCalledWith({ touchId: false });
  });

  it('requires Touch ID before disabling transaction confirmation when Touch ID is on', async () => {
    configState.touchId = true;
    await runConfig('confirmTx');
    expect(requireTouchId).toHaveBeenCalledOnce();
    expect(saveConfig).toHaveBeenCalledWith({ confirmBeforeTransaction: false });
  });

  it('does not save when Touch ID verification fails', async () => {
    configState.touchId = true;
    requireTouchId.mockRejectedValueOnce(new Error('Touch ID verification failed'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('exit'); }) as never);

    await expect(runConfig('confirmTx')).rejects.toThrow('exit');
    expect(saveConfig).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });

  it('only asks for a plain confirmation when Touch ID is off', async () => {
    configState.touchId = false;
    await runConfig('confirmTx');
    expect(requireTouchId).not.toHaveBeenCalled();
    expect(saveConfig).toHaveBeenCalledWith({ confirmBeforeTransaction: false });
  });

  it('still lets users switch Touch ID off on non-macOS (where it cannot run)', async () => {
    configState.touchId = true;
    platformState.value = 'linux';
    await runConfig('touchId');
    expect(requireTouchId).not.toHaveBeenCalled();
    expect(saveConfig).toHaveBeenCalledWith({ touchId: false });
  });
});
