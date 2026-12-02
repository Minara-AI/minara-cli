/**
 * Integration tests for the logout command (M-352): a failed server-side
 * revocation must not be reported as a successful logout.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/config.js', () => ({
  loadCredentials: vi.fn(),
  clearCredentials: vi.fn(),
  loadConfig: () => ({ baseUrl: 'https://api.minara.ai' }),
}));

vi.mock('../../src/api/auth.js', () => ({
  logout: vi.fn(),
}));

vi.mock('@inquirer/prompts', () => ({
  confirm: vi.fn(),
}));

vi.mock('ora', () => ({
  default: () => ({ start: () => ({ stop: () => {}, succeed: () => {}, text: '' }) }),
}));

async function fresh() {
  vi.resetModules();
  const config = await import('../../src/config.js');
  const auth = await import('../../src/api/auth.js');
  const { logoutCommand } = await import('../../src/commands/logout.js');
  return {
    logoutCommand,
    loadCreds: vi.mocked(config.loadCredentials),
    clearCreds: vi.mocked(config.clearCredentials),
    logoutApi: vi.mocked(auth.logout),
  };
}

let logs: string[];
let errors: string[];
let exitSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  logs = [];
  errors = [];
  vi.spyOn(console, 'log').mockImplementation((...a) => { logs.push(a.join(' ')); });
  vi.spyOn(console, 'error').mockImplementation((...a) => { errors.push(a.join(' ')); });
  exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('exit'); }) as never);
});

afterEach(() => exitSpy.mockRestore());

describe('logout', () => {
  it('revokes the server session, then clears local credentials', async () => {
    const { logoutCommand, loadCreds, clearCreds, logoutApi } = await fresh();
    loadCreds.mockReturnValue({ accessToken: 'tok' });
    logoutApi.mockResolvedValue({ success: true });

    await logoutCommand.parseAsync(['-y'], { from: 'user' });

    expect(logoutApi).toHaveBeenCalledWith('tok');
    expect(clearCreds).toHaveBeenCalledOnce();
    expect(logs.join('\n')).toContain('server session revoked');
  });

  it('keeps local credentials and fails when the server could not revoke the session', async () => {
    const { logoutCommand, loadCreds, clearCreds, logoutApi } = await fresh();
    loadCreds.mockReturnValue({ accessToken: 'tok' });
    logoutApi.mockResolvedValue({ success: false, error: { code: 503, message: 'Service Unavailable' } });

    await expect(logoutCommand.parseAsync(['-y'], { from: 'user' })).rejects.toThrow('exit');

    expect(clearCreds).not.toHaveBeenCalled();
    expect(errors.join('\n')).toContain('Could not revoke your session on the server (Service Unavailable)');
    expect(logs.join('\n')).not.toMatch(/Logged out/);
  });

  it('treats a network error like a failed revocation', async () => {
    const { logoutCommand, loadCreds, clearCreds, logoutApi } = await fresh();
    loadCreds.mockReturnValue({ accessToken: 'tok' });
    logoutApi.mockRejectedValue(new Error('fetch failed'));

    await expect(logoutCommand.parseAsync(['-y'], { from: 'user' })).rejects.toThrow('exit');

    expect(clearCreds).not.toHaveBeenCalled();
    expect(errors.join('\n')).toContain('fetch failed');
  });

  it('--local clears local credentials anyway, with a warning', async () => {
    const { logoutCommand, loadCreds, clearCreds, logoutApi } = await fresh();
    loadCreds.mockReturnValue({ accessToken: 'tok' });
    logoutApi.mockResolvedValue({ success: false, error: { code: 503, message: 'Service Unavailable' } });

    await logoutCommand.parseAsync(['-y', '--local'], { from: 'user' });

    expect(clearCreds).toHaveBeenCalledOnce();
    expect(logs.join('\n')).toContain('stays valid until it expires');
  });

  it('an already-expired session (401) counts as logged out', async () => {
    const { logoutCommand, loadCreds, clearCreds, logoutApi } = await fresh();
    loadCreds.mockReturnValue({ accessToken: 'tok' });
    logoutApi.mockResolvedValue({ success: false, error: { code: 401, message: 'Unauthorized' } });

    await logoutCommand.parseAsync(['-y'], { from: 'user' });

    expect(clearCreds).toHaveBeenCalledOnce();
  });
});
