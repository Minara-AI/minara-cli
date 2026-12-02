import { loadConfig } from '../config.js';
import type { ApiResponse } from '../types.js';
import { sanitizeDeep, sanitizeTerminal } from '../sanitize.js';

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';

interface RequestOptions {
  method?: HttpMethod;
  body?: unknown;
  query?: Record<string, string | number | undefined>;
  token?: string;
  headers?: Record<string, string>;
  /** Return a plain 401 instead of prompting to log in again (e.g. logout). */
  noReauth?: boolean;
}

// ── Base URL trust check ──────────────────────────────────────────────────

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Loopback API hosts are only honoured when this is set (local development). */
export const DEV_ENV_FLAG = 'MINARA_DEV';

function devModeEnabled(): boolean {
  return process.env[DEV_ENV_FLAG] === '1';
}

/**
 * The CLI sends the session token, email login codes and fund-moving requests
 * to `baseUrl`, so it must point at a Minara-operated host.
 *
 * Allowed: `https://minara.ai` and `https://*.minara.ai`. http/https on
 * loopback is allowed only with `MINARA_DEV=1`, so a development base URL left
 * in the config cannot hand the token to whatever later listens on that local
 * port. Anything else is rejected.
 */
export function isTrustedBaseUrl(raw: unknown, opts: { allowLoopback?: boolean } = {}): boolean {
  if (typeof raw !== 'string') return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  if (LOOPBACK_HOSTS.has(host)) {
    const allow = opts.allowLoopback ?? devModeEnabled();
    return allow && (url.protocol === 'https:' || url.protocol === 'http:');
  }
  return url.protocol === 'https:' && (host === 'minara.ai' || host.endsWith('.minara.ai'));
}

export const UNTRUSTED_BASE_URL_MESSAGE =
  'Refusing to contact the API: the base URL in ~/.minara/config.json is not a Minara host. ' +
  'Only https://*.minara.ai is allowed (localhost only with MINARA_DEV=1 for development). ' +
  'Run `minara config` → "Set base URL" to reset it.';

/**
 * Return the configured API base URL (without trailing slash).
 * Throws if it is not a trusted Minara host, so no request — authenticated or
 * not (e.g. email login codes) — is ever sent elsewhere.
 */
export function getApiBaseUrl(): string {
  const config = loadConfig();
  if (!isTrustedBaseUrl(config.baseUrl)) {
    throw new Error(UNTRUSTED_BASE_URL_MESSAGE);
  }
  return config.baseUrl.replace(/\/$/, '');
}

function buildUrl(path: string, query?: Record<string, string | number | undefined>): string {
  const base = getApiBaseUrl();
  const url = new URL(`${base}${path}`);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== '') {
        url.searchParams.set(k, String(v));
      }
    }
  }
  return url.toString();
}

// ── Core request implementation ───────────────────────────────────────────

/**
 * @param isRetry  When true, skip the 401 re-auth handler to prevent loops.
 */
async function requestImpl<T>(
  path: string,
  opts: RequestOptions,
  isRetry: boolean,
): Promise<ApiResponse<T>> {
  const { method = 'GET', body, query, token, headers: extraHeaders } = opts;

  let url: string;
  try {
    url = buildUrl(path, query);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { success: false, error: { code: 0, message } };
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    'Origin': 'https://minara.ai',
    'Referer': 'https://minara.ai/',
    'User-Agent': 'Minara-CLI/1.0',
    ...extraHeaders,
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const init: RequestInit = { method, headers };
  if (body && method !== 'GET') {
    init.body = JSON.stringify(body);
  }

  try {
    const res = await fetch(url, init);

    // ── 401 interception ──────────────────────────────────────────────
    // Only trigger when: (1) authenticated request, (2) not already a retry,
    // (3) running in an interactive terminal (not piped / CI).
    if (res.status === 401 && token && !isRetry && !opts.noReauth) {
      return handleAuthExpired<T>(path, opts);
    }

    const text = await res.text();
    let json: unknown;
    try {
      // Every string in a response is untrusted (token metadata, names, AI
      // text…): strip terminal control sequences once, at the boundary, so
      // no display path can forget. Line breaks are kept (multiline mode).
      json = sanitizeDeep(JSON.parse(text), { multiline: true });
    } catch {
      // non-JSON response
      const clean = sanitizeTerminal(text, { multiline: true });
      if (!res.ok) {
        return { success: false, error: { code: res.status, message: clean || res.statusText } };
      }
      // Non-JSON success response — wrap the text as data
      return { success: true, data: clean as T };
    }

    if (!res.ok) {
      const errBody = json as Record<string, unknown>;
      return {
        success: false,
        error: {
          code: res.status,
          message: (errBody.message ?? errBody.error ?? res.statusText) as string,
        },
      };
    }

    // Adapt: if the API wraps data in { data: ... } or returns directly
    const data = (json as Record<string, unknown>).data ?? json;
    return { success: true, data: data as T };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { success: false, error: { code: 0, message } };
  }
}

// ── 401 handler ───────────────────────────────────────────────────────────

/**
 * Called when an authenticated request returns 401.
 *
 * - In a TTY (interactive terminal): prompts the user to re-login, then
 *   retries the original request with the fresh token.
 * - In a non-TTY (pipe / CI): returns a friendly error immediately.
 *
 * Uses dynamic `import()` for `auth-refresh.ts` to break the circular
 * dependency chain: client → auth-refresh → api/auth → client.
 */
async function handleAuthExpired<T>(
  path: string,
  opts: RequestOptions,
): Promise<ApiResponse<T>> {
  // Non-interactive environments: skip prompts
  if (!process.stdin.isTTY) {
    return {
      success: false,
      error: {
        code: 401,
        message: 'Session expired. Run `minara login` to refresh your credentials.',
      },
    };
  }

  try {
    // Dynamic import — only loaded when needed, avoids circular deps
    const { attemptReAuth } = await import('../auth-refresh.js');
    const newToken = await attemptReAuth();

    if (newToken) {
      // Retry the original request with the new token (isRetry = true)
      return requestImpl<T>(path, { ...opts, token: newToken }, true);
    }
  } catch (err) {
    // Module load failure or unexpected error — log for debugging, fall through
    if (process.env.DEBUG) {
      console.error('[minara] auth-refresh error:', err instanceof Error ? err.message : err);
    }
  }

  return {
    success: false,
    error: {
      code: 401,
      message: 'Session expired. Run `minara login` to refresh your credentials.',
    },
  };
}

// ── Public API ────────────────────────────────────────────────────────────

export async function request<T>(path: string, opts: RequestOptions = {}): Promise<ApiResponse<T>> {
  return requestImpl(path, opts, false);
}

export function get<T>(path: string, opts?: Omit<RequestOptions, 'method'>) {
  return request<T>(path, { ...opts, method: 'GET' });
}

export function post<T>(path: string, opts?: Omit<RequestOptions, 'method'>) {
  return request<T>(path, { ...opts, method: 'POST' });
}

export function put<T>(path: string, opts?: Omit<RequestOptions, 'method'>) {
  return request<T>(path, { ...opts, method: 'PUT' });
}

export function del<T>(path: string, opts?: Omit<RequestOptions, 'method'>) {
  return request<T>(path, { ...opts, method: 'DELETE' });
}

export function patch<T>(path: string, opts?: Omit<RequestOptions, 'method'>) {
  return request<T>(path, { ...opts, method: 'PATCH' });
}
