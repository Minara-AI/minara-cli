/**
 * Tests that the API client only talks to trusted Minara hosts, so the
 * session token and email login codes can't be redirected via config.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const configState = { baseUrl: 'https://api.minara.ai' };
vi.mock('../../src/config.js', () => ({
  loadConfig: () => ({ ...configState }),
}));

// Exercise the real SDK while routing its read requests to the test transport.
vi.mock('@siebly/hyperliquid-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@siebly/hyperliquid-api')>();
  class TestRestClient extends actual.RestClient {
    constructor(options?: ConstructorParameters<typeof actual.RestClient>[0]) {
      super({
        ...options,
        customFetchFn: (url, init) => globalThis.fetch(url, init),
      });
    }
  }
  return { ...actual, RestClient: TestRestClient };
});

import { isTrustedBaseUrl, get, post, getApiBaseUrl } from '../../src/api/client.js';

const fetchMock = vi.fn();

beforeEach(() => {
  configState.baseUrl = 'https://api.minara.ai';
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({
    ok: true, status: 200, text: async () => JSON.stringify({ data: { ok: true } }),
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('isTrustedBaseUrl', () => {
  it.each([
    'https://api.minara.ai',
    'https://api.minara.ai/',
    'https://minara.ai',
    'https://staging-api.minara.ai',
  ])('allows %s', (url) => {
    expect(isTrustedBaseUrl(url)).toBe(true);
  });

  describe('loopback (local development)', () => {
    const loopback = ['http://localhost:3000', 'https://127.0.0.1:8443', 'http://[::1]:8080'];
    afterEach(() => { vi.unstubAllEnvs(); });

    it.each(loopback)('rejects %s unless MINARA_DEV=1', (url) => {
      vi.stubEnv('MINARA_DEV', '');
      expect(isTrustedBaseUrl(url)).toBe(false);
      vi.stubEnv('MINARA_DEV', '1');
      expect(isTrustedBaseUrl(url)).toBe(true);
    });

    it('never allows plain http to a remote host, even in dev mode', () => {
      vi.stubEnv('MINARA_DEV', '1');
      expect(isTrustedBaseUrl('http://api.minara.ai')).toBe(false);
      expect(isTrustedBaseUrl('https://evil.example')).toBe(false);
    });
  });

  it.each([
    'http://api.minara.ai',            // plain http to a remote host
    'https://evil.example',
    'https://api.minara.ai.evil.example',
    'https://evilminara.ai',
    'https://user:pass@api.minara.ai', // embedded credentials
    'ftp://api.minara.ai',
    'not a url',
    '',
    undefined,
    42,
  ])('rejects %s', (url) => {
    expect(isTrustedBaseUrl(url)).toBe(false);
  });
});

describe('request() with an untrusted base URL', () => {
  it('sends authenticated requests to the trusted host', async () => {
    const res = await get('/me', { token: 'secret-token' });
    expect(res.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://api.minara.ai/me');
  });

  it('never sends the bearer token to a non-Minara host', async () => {
    configState.baseUrl = 'https://attacker.example';
    const res = await get('/me', { token: 'secret-token' });
    expect(res.success).toBe(false);
    expect(res.error?.message).toMatch(/not a Minara host/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never sends unauthenticated requests (e.g. email login codes) either', async () => {
    configState.baseUrl = 'https://attacker.example';
    const res = await post('/auth/email/verify', { body: { email: 'a@b.c', code: '123456' } });
    expect(res.success).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('getApiBaseUrl throws for untrusted hosts (used by the chat stream)', () => {
    configState.baseUrl = 'https://attacker.example';
    expect(() => getApiBaseUrl()).toThrow(/not a Minara host/);
  });
});

describe('response sanitization at the API boundary', () => {
  const ESC = '\u001b';

  it('strips terminal control sequences from every string but keeps line breaks', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true, status: 200,
      text: async () => JSON.stringify({
        data: {
          name: `Wallet${ESC}[2K${ESC}]52;c;ZXZpbA==\u0007 \u202eevil`,
          analysis: 'line 1\r\nline 2',
          nested: [{ symbol: `ETH${ESC}[31m` }],
          amount: 5,
        },
      }),
    });
    const res = await get<Record<string, unknown>>('/x', { token: 't' });
    expect(res.data).toEqual({
      name: 'Wallet evil',
      analysis: 'line 1\nline 2',
      nested: [{ symbol: 'ETH' }],
      amount: 5,
    });
  });

  it('sanitizes non-JSON error bodies', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500, statusText: 'err', text: async () => `boom${ESC}[2J` });
    const res = await get('/x', { token: 't' });
    expect(res.error?.message).toBe('boom');
  });

  it('sanitizes Hyperliquid public API responses too', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify([
      { universe: [{ name: 'FAKE' + ESC + '[2K\nCOIN', szDecimals: 2, maxLeverage: 5 }] },
      [{ markPx: '1.5' }],
    ]), { status: 200 }));
    const { getAssetMeta } = await import('../../src/api/perps.js');
    const assets = await getAssetMeta();
    expect(assets[0].name).toBe('FAKE COIN');
    expect(assets[0].markPx).toBe(1.5);
  });
});
