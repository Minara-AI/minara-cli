/**
 * Unit tests for src/auth-refresh.ts
 *
 * Tests the interactive re-authentication flow that triggers on 401.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mocks ─────────────────────────────────────────────────────────────────

vi.mock('@inquirer/prompts', () => ({
  confirm: vi.fn(),
  input: vi.fn(),
}));

vi.mock('../src/config.js', () => ({
  loadCredentials: vi.fn(),
  saveCredentials: vi.fn(),
  loadConfig: () => ({ baseUrl: 'https://api.minara.ai' }),
}));

vi.mock('../src/api/auth.js', () => ({
  sendEmailCode: vi.fn(),
  verifyEmailCode: vi.fn(),
}));

import { confirm, input } from '@inquirer/prompts';
import { loadCredentials, saveCredentials } from '../src/config.js';
import { sendEmailCode, verifyEmailCode } from '../src/api/auth.js';

const mockConfirm = vi.mocked(confirm);
const mockInput = vi.mocked(input);
const mockLoadCredentials = vi.mocked(loadCredentials);
const mockSaveCredentials = vi.mocked(saveCredentials);
const mockSendEmailCode = vi.mocked(sendEmailCode);
const mockVerifyEmailCode = vi.mocked(verifyEmailCode);

/** Identity of the expiring token, as recorded when the command loaded it. */
let expected: { userId?: string; email?: string } | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  expected = undefined;
});

describe('attemptReAuth', () => {
  /** Walk through a successful email-code login returning `user`. */
  function loginAs(saved: Record<string, string>, user: Record<string, string>) {
    expected = { userId: saved.userId, email: saved.email };
    mockConfirm.mockResolvedValueOnce(true);
    mockLoadCredentials.mockReturnValue({ accessToken: 'old', ...saved });
    mockSendEmailCode.mockResolvedValue({ success: true });
    if (!saved.email) mockInput.mockResolvedValueOnce(user.email ?? 'typed@test.com');
    mockInput.mockResolvedValueOnce('123456');
    mockVerifyEmailCode.mockResolvedValue({ success: true, data: user as never });
  }

  it('fails when the user declines re-login', async () => {
    mockConfirm.mockResolvedValueOnce(false);

    const { attemptReAuth } = await import('../src/auth-refresh.js');
    expect(await attemptReAuth({ replayable: true, expected })).toEqual({ kind: 'failed' });
    expect(mockSendEmailCode).not.toHaveBeenCalled();
  });

  it('retries a read when the same user id signs in again', async () => {
    loginAs({ userId: 'u1', email: 'saved@test.com' }, { id: 'u1', access_token: 'new-fresh-token', email: 'saved@test.com', displayName: 'TestUser' });

    const { attemptReAuth } = await import('../src/auth-refresh.js');
    expect(await attemptReAuth({ replayable: true, expected })).toEqual({ kind: 'retry', token: 'new-fresh-token' });

    expect(mockSaveCredentials).toHaveBeenCalledWith({
      accessToken: 'new-fresh-token',
      userId: 'u1',
      email: 'saved@test.com',
      displayName: 'TestUser',
    });
    expect(mockSendEmailCode).toHaveBeenCalledWith({ email: 'saved@test.com', platform: 'web' });
  });

  it('never replays a write, even for the same account (M-366)', async () => {
    loginAs({ userId: 'u1', email: 'me@test.com' }, { id: 'u1', access_token: 'fresh', email: 'me@test.com' });

    const { attemptReAuth } = await import('../src/auth-refresh.js');
    const outcome = await attemptReAuth({ replayable: false, expected });

    expect(outcome.kind).toBe('renewed');
    expect(outcome).toMatchObject({ token: 'fresh' }); // same account: later requests may use it
    expect((outcome as { message: string }).message).toMatch(/NOT sent automatically.*run the command again/i);
  });

  it('defaults to treating the request as a write', async () => {
    loginAs({ userId: 'u1' }, { id: 'u1', access_token: 'fresh', email: 'me@test.com' });

    const { attemptReAuth } = await import('../src/auth-refresh.js');
    expect((await attemptReAuth()).kind).toBe('renewed');
  });

  it('fails closed when the old credentials carry no identity (M-366)', async () => {
    loginAs({}, { id: 'u2', access_token: 'manual-token', email: 'typed@test.com' });

    const { attemptReAuth } = await import('../src/auth-refresh.js');
    const outcome = await attemptReAuth({ replayable: true, expected });

    expect(outcome.kind).toBe('renewed');
    expect(outcome).not.toHaveProperty('token');
    expect((outcome as { message: string }).message).toMatch(/could not be matched/);
    expect(mockSendEmailCode).toHaveBeenCalledWith({ email: 'typed@test.com', platform: 'web' });
    // the user did authenticate, so the new session is kept
    expect(mockSaveCredentials).toHaveBeenCalledWith(expect.objectContaining({ accessToken: 'manual-token' }));
  });

  it('fails closed when the server returns no identity (M-366)', async () => {
    loginAs({ userId: 'u1', email: 'me@test.com' }, { access_token: 'fresh' });

    const { attemptReAuth } = await import('../src/auth-refresh.js');
    const outcome = await attemptReAuth({ replayable: true, expected });
    expect(outcome.kind).toBe('renewed');
    expect(outcome).not.toHaveProperty('token');
  });

  it('uses the server-returned email, not the remembered one, when user ids are missing', async () => {
    loginAs({ email: 'me@test.com' }, { access_token: 'fresh', email: 'ME@test.com' });

    const { attemptReAuth } = await import('../src/auth-refresh.js');
    expect(await attemptReAuth({ replayable: true, expected })).toEqual({ kind: 'retry', token: 'fresh' });
  });

  it('does not replay when a different user id signs in', async () => {
    loginAs({ userId: 'u-original', email: 'me@test.com' }, { id: 'u-other', access_token: 'other-token', email: 'me@test.com' });

    const { attemptReAuth } = await import('../src/auth-refresh.js');
    const outcome = await attemptReAuth({ replayable: true, expected });

    expect(outcome.kind).toBe('renewed');
    expect(outcome).not.toHaveProperty('token');
    expect((outcome as { message: string }).message).toMatch(/different account/);
    expect(mockSaveCredentials).toHaveBeenCalledWith(expect.objectContaining({ accessToken: 'other-token', userId: 'u-other' }));
  });

  it('does not replay when a different email signs in', async () => {
    loginAs({ email: 'me@test.com' }, { id: 'u9', access_token: 'other-token', email: 'someone-else@test.com' });

    const { attemptReAuth } = await import('../src/auth-refresh.js');
    const outcome = await attemptReAuth({ replayable: true, expected });
    expect(outcome.kind).toBe('renewed');
    expect((outcome as { message: string }).message).toMatch(/different account/);
  });

  it('treats email case differences as the same account', async () => {
    loginAs({ userId: 'u1', email: 'Me@Test.com' }, { id: 'u1', access_token: 'fresh', email: 'me@test.com' });

    const { attemptReAuth } = await import('../src/auth-refresh.js');
    expect(await attemptReAuth({ replayable: true, expected })).toEqual({ kind: 'retry', token: 'fresh' });
  });

  it('compares with the account the command started with, not the credentials file (M-432)', async () => {
    // Another terminal signed in to account u2 while this command (token of u1) ran
    mockConfirm.mockResolvedValueOnce(true);
    mockLoadCredentials.mockReturnValue({ accessToken: 'b-token', userId: 'u2', email: 'b@test.com' });
    mockSendEmailCode.mockResolvedValue({ success: true });
    mockInput.mockResolvedValueOnce('123456');
    mockVerifyEmailCode.mockResolvedValue({ success: true, data: { id: 'u2', access_token: 'b-fresh', email: 'b@test.com' } as never });

    const { attemptReAuth } = await import('../src/auth-refresh.js');
    const outcome = await attemptReAuth({ replayable: true, expected: { userId: 'u1', email: 'a@test.com' } });

    expect(outcome.kind).toBe('renewed');
    expect(outcome).not.toHaveProperty('token'); // u1's command must never continue as u2
    expect((outcome as { message: string }).message).toMatch(/different account/);
    // the code goes to the command's own account
    expect(mockSendEmailCode).toHaveBeenCalledWith({ email: 'a@test.com', platform: 'web' });
  });

  it('fails closed when the identity of the expiring token is unknown (M-432)', async () => {
    mockConfirm.mockResolvedValueOnce(true);
    mockLoadCredentials.mockReturnValue({ accessToken: 'x', userId: 'u1', email: 'me@test.com' });
    mockSendEmailCode.mockResolvedValue({ success: true });
    mockInput.mockResolvedValueOnce('123456');
    mockVerifyEmailCode.mockResolvedValue({ success: true, data: { id: 'u1', access_token: 'fresh', email: 'me@test.com' } as never });

    const { attemptReAuth } = await import('../src/auth-refresh.js');
    const outcome = await attemptReAuth({ replayable: true }); // no expected identity
    expect(outcome.kind).toBe('renewed');
    expect(outcome).not.toHaveProperty('token');
  });

  it('fails when sending the email code fails', async () => {
    mockConfirm.mockResolvedValueOnce(true);
    mockLoadCredentials.mockReturnValue({ accessToken: 'old', email: 'user@test.com' });
    mockSendEmailCode.mockResolvedValue({ success: false, error: { code: 429, message: 'Rate limited' } });

    const { attemptReAuth } = await import('../src/auth-refresh.js');
    expect(await attemptReAuth({ replayable: true, expected })).toEqual({ kind: 'failed' });
    expect(mockVerifyEmailCode).not.toHaveBeenCalled();
  });

  it('fails when verification fails', async () => {
    mockConfirm.mockResolvedValueOnce(true);
    mockLoadCredentials.mockReturnValue({ accessToken: 'old', email: 'user@test.com' });
    mockSendEmailCode.mockResolvedValue({ success: true });
    mockInput.mockResolvedValueOnce('wrong-code');
    mockVerifyEmailCode.mockResolvedValue({ success: false, error: { code: 400, message: 'Invalid code' } });

    const { attemptReAuth } = await import('../src/auth-refresh.js');
    expect(await attemptReAuth({ replayable: true, expected })).toEqual({ kind: 'failed' });
    expect(mockSaveCredentials).not.toHaveBeenCalled();
  });

  it('fails when the response has no access_token', async () => {
    loginAs({ userId: 'u1', email: 'user@test.com' }, { id: 'u1' });

    const { attemptReAuth } = await import('../src/auth-refresh.js');
    expect(await attemptReAuth({ replayable: true, expected })).toEqual({ kind: 'failed' });
  });

  it('handles prompt cancellation gracefully', async () => {
    mockConfirm.mockRejectedValueOnce(new Error('Prompt was closed'));

    const { attemptReAuth } = await import('../src/auth-refresh.js');
    expect(await attemptReAuth({ replayable: true, expected })).toEqual({ kind: 'failed' });
  });
});
