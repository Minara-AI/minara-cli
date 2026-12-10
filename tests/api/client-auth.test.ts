/**
 * Tests for the 401 auto-reauth logic in src/api/client.ts.
 *
 * Separated from client.test.ts because these tests need to mock
 * auth-refresh and process.stdin.isTTY.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock config
vi.mock('../../src/config.js', () => ({
  loadConfig: () => ({ baseUrl: 'https://test-api.minara.ai' }),
}));

// Mock auth-refresh module (used via dynamic import in client.ts)
const mockAttemptReAuth = vi.fn();
vi.mock('../../src/auth-refresh.js', () => ({
  attemptReAuth: mockAttemptReAuth,
}));

// Mock global fetch
const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

import { get, post } from '../../src/api/client.js';
import { _resetSessionForTests, noteTransactionConfirmed, rememberSessionIdentity } from '../../src/session.js';

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

// Save original isTTY and restore after tests
const originalIsTTY = process.stdin.isTTY;

beforeEach(() => {
  mockFetch.mockReset();
  mockAttemptReAuth.mockReset();
  _resetSessionForTests();
});

afterEach(() => {
  Object.defineProperty(process.stdin, 'isTTY', {
    value: originalIsTTY,
    writable: true,
    configurable: true,
  });
});

describe('client 401 auto-reauth', () => {
  // ── 401 without token → normal error ─────────────────────────────────

  it('should return 401 error normally when no token was sent', async () => {
    mockFetch.mockResolvedValue(jsonResponse({ message: 'Unauthorized' }, 401));

    const res = await get('/public-endpoint');

    expect(res.success).toBe(false);
    expect(res.error?.code).toBe(401);
    expect(mockAttemptReAuth).not.toHaveBeenCalled();
  });

  // ── 401 with token in non-TTY → friendly error, no prompt ────────────

  it('should skip re-auth prompt in non-TTY mode', async () => {
    Object.defineProperty(process.stdin, 'isTTY', {
      value: false,
      writable: true,
      configurable: true,
    });

    mockFetch.mockResolvedValue(jsonResponse({ message: 'Token expired' }, 401));

    const res = await get('/protected', { token: 'expired-token' });

    expect(res.success).toBe(false);
    expect(res.error?.code).toBe(401);
    expect(res.error?.message).toContain('Session expired');
    expect(mockAttemptReAuth).not.toHaveBeenCalled();
  });

  // ── 401 with token in TTY → triggers re-auth ────────────────────────

  function tty() {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, writable: true, configurable: true });
  }

  it('should re-auth and retry a GET (read) on 401 in TTY mode', async () => {
    tty();
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ message: 'Token expired' }, 401))
      .mockResolvedValueOnce(jsonResponse({ data: { id: 1, name: 'success' } }));
    mockAttemptReAuth.mockResolvedValue({ kind: 'retry', token: 'fresh-new-token' });

    const res = await get<{ id: number; name: string }>('/me', { token: 'old-expired-token' });

    expect(res.success).toBe(true);
    expect(res.data).toEqual({ id: 1, name: 'success' });
    expect(mockAttemptReAuth).toHaveBeenCalledWith(expect.objectContaining({ replayable: true }));
    expect(mockFetch).toHaveBeenCalledTimes(2);
    const retryHeaders = (mockFetch.mock.calls[1][1] as RequestInit).headers as Record<string, string>;
    expect(retryHeaders['Authorization']).toBe('Bearer fresh-new-token');
  });

  it('should return 401 error when user declines re-auth', async () => {
    tty();
    mockFetch.mockResolvedValue(jsonResponse({ message: 'Token expired' }, 401));
    mockAttemptReAuth.mockResolvedValue({ kind: 'failed' });

    const res = await get('/protected', { token: 'expired-token' });

    expect(res.success).toBe(false);
    expect(res.error?.code).toBe(401);
    expect(res.error?.message).toMatch(/minara login/);
    expect(mockFetch).toHaveBeenCalledTimes(1); // no retry
  });

  it('should not trigger re-auth again if retry also returns 401', async () => {
    tty();
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ message: 'Token expired' }, 401))
      .mockResolvedValueOnce(jsonResponse({ message: 'Still unauthorized' }, 401));
    mockAttemptReAuth.mockResolvedValue({ kind: 'retry', token: 'supposedly-new-token' });

    const res = await get('/protected', { token: 'bad-token' });

    expect(res.success).toBe(false);
    expect(res.error?.code).toBe(401);
    expect(mockAttemptReAuth).toHaveBeenCalledOnce();
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  // ── M-366: writes are never replayed ────────────────────────────────

  it('never replays a write (POST) after re-login: the user must re-run and re-confirm', async () => {
    tty();
    mockFetch.mockResolvedValueOnce(jsonResponse({ message: 'Token expired' }, 401));
    mockAttemptReAuth.mockResolvedValue({ kind: 'renewed', message: 'Signed in again. Run the command again.', token: 'fresh-w' });

    const res = await post('/v1/tx/cross-chain/swaps', { token: 'old-w', body: { amount: 100 } });

    expect(mockAttemptReAuth).toHaveBeenCalledWith(expect.objectContaining({ replayable: false }));
    expect(res.success).toBe(false);
    expect(res.error).toEqual({ code: 401, message: 'Signed in again. Run the command again.' });
    expect(mockFetch).toHaveBeenCalledTimes(1); // the swap was never sent again
  });

  it('replays a read-only POST marked replayable, keeping its body', async () => {
    tty();
    mockFetch
      .mockResolvedValueOnce(jsonResponse({}, 401))
      .mockResolvedValueOnce(jsonResponse({ data: { ok: true } }));
    mockAttemptReAuth.mockResolvedValue({ kind: 'retry', token: 'new-token-r' });

    const res = await post('/v1/tx/cross-chain/swaps-simulate', {
      token: 'old-token-r', body: { amount: 100, chain: 'solana' }, replayable: true,
    });

    expect(mockAttemptReAuth).toHaveBeenCalledWith(expect.objectContaining({ replayable: true }));
    expect(res.success).toBe(true);
    const retryInit = mockFetch.mock.calls[1][1] as RequestInit;
    expect(retryInit.method).toBe('POST');
    expect(retryInit.body).toBe(JSON.stringify({ amount: 100, chain: 'solana' }));
  });

  it('after a same-account re-login, later requests of the command use the new token without prompting again', async () => {
    tty();
    mockFetch
      .mockResolvedValueOnce(jsonResponse({}, 401))                    // quote with the expired token
      .mockResolvedValueOnce(jsonResponse({ data: { quote: 1 } }))     // quote retried with the new token
      .mockResolvedValueOnce(jsonResponse({ data: { txId: 'tx' } }));  // swap, sent once, after confirmation
    mockAttemptReAuth.mockResolvedValue({ kind: 'retry', token: 'renewed-s' });

    await post('/v1/tx/cross-chain/swaps-simulate', { token: 'expired-s', replayable: true });
    noteTransactionConfirmed(); // the user confirms the swap after the re-login
    const swap = await post('/v1/tx/cross-chain/swaps', { token: 'expired-s', body: { amount: 1 } });

    expect(swap.success).toBe(true);
    expect(mockAttemptReAuth).toHaveBeenCalledOnce();
    const swapHeaders = (mockFetch.mock.calls[2][1] as RequestInit).headers as Record<string, string>;
    expect(swapHeaders['Authorization']).toBe('Bearer renewed-s');
  });

  it('does not carry a token over to later requests when the account could not be confirmed', async () => {
    tty();
    mockFetch
      .mockResolvedValueOnce(jsonResponse({}, 401))
      .mockResolvedValueOnce(jsonResponse({}, 401));
    mockAttemptReAuth
      .mockResolvedValueOnce({ kind: 'renewed', message: 'could not be matched' })
      .mockResolvedValueOnce({ kind: 'failed' });

    await get('/me', { token: 'expired-u' });
    noteTransactionConfirmed();
    await post('/v1/tx/cross-chain/swaps', { token: 'expired-u' });

    const headers = (mockFetch.mock.calls[1][1] as RequestInit).headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer expired-u');
  });

  // ── M-432: identity of the command's token; no writes after re-login ─

  it('passes the identity the command loaded the token with, not the credentials file', async () => {
    tty();
    rememberSessionIdentity('cmd-token', { userId: 'u1', email: 'a@test.com' });
    mockFetch.mockResolvedValueOnce(jsonResponse({}, 401));
    mockAttemptReAuth.mockResolvedValue({ kind: 'failed' });

    await get('/me', { token: 'cmd-token' });

    expect(mockAttemptReAuth).toHaveBeenCalledWith({ replayable: true, expected: { userId: 'u1', email: 'a@test.com' } });
  });

  it('sends no further writes after a re-login until the user confirms again (e.g. perps close --all)', async () => {
    tty();
    noteTransactionConfirmed(); // "Close 3 positions?" confirmed before the loop
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ data: { ok: 1 } }))   // order 1
      .mockResolvedValueOnce(jsonResponse({}, 401));              // order 2: session expired
    mockAttemptReAuth.mockResolvedValue({ kind: 'renewed', message: 'Signed in again.', token: 'fresh-c' });

    const first = await post('/perps/orders', { token: 'tok-c', body: { n: 1 } });
    const second = await post('/perps/orders', { token: 'tok-c', body: { n: 2 } });
    const third = await post('/perps/orders', { token: 'tok-c', body: { n: 3 } });

    expect(first.success).toBe(true);
    expect(second.success).toBe(false);
    expect(third.success).toBe(false);
    expect(third.error?.message).toMatch(/signed in again during this command/i);
    expect(mockFetch).toHaveBeenCalledTimes(2); // order 3 was never sent with pre-login prices
  });

  it('still allows reads after a re-login', async () => {
    tty();
    mockFetch
      .mockResolvedValueOnce(jsonResponse({}, 401))
      .mockResolvedValueOnce(jsonResponse({ data: { a: 1 } }))
      .mockResolvedValueOnce(jsonResponse({ data: { b: 2 } }))
      .mockResolvedValueOnce(jsonResponse({ data: { quote: 3 } }));
    mockAttemptReAuth.mockResolvedValue({ kind: 'retry', token: 'fresh-r2' });

    await get('/me', { token: 'tok-r2' });
    const read = await get('/positions', { token: 'tok-r2' });
    const quote = await post('/v1/tx/cross-chain/swaps-simulate', { token: 'tok-r2', replayable: true });

    expect(read.success).toBe(true);
    expect(quote.success).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(4);
  });
});
