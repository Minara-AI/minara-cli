import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, unlinkSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Credentials } from './types.js';
import { rememberSessionIdentity } from './session.js';

const MINARA_DIR = join(homedir(), '.minara');
const CREDENTIALS_FILE = join(MINARA_DIR, 'credentials.json');
const CONFIG_FILE = join(MINARA_DIR, 'config.json');

// ─── Directory ───────────────────────────────────────────────────────────────

/** Best-effort chmod — ignored on platforms / filesystems that don't support it. */
function tightenMode(path: string, mode: number): void {
  try {
    chmodSync(path, mode);
  } catch {
    // e.g. Windows or a read-only mount — nothing more we can do
  }
}

function ensureDir(): void {
  if (!existsSync(MINARA_DIR)) {
    mkdirSync(MINARA_DIR, { recursive: true });
  }
  // Re-apply on every call: a pre-existing directory may have looser permissions
  tightenMode(MINARA_DIR, 0o700);
}

/**
 * Write a private file atomically: write a temp file next to it, then rename
 * it over the target, so an interrupted write (crash, full disk, Ctrl-C)
 * leaves either the old file or the new one, never a truncated file.
 * `mode` in writeFileSync only applies when the file is created, so
 * permissions are re-applied explicitly.
 */
function writePrivateFile(path: string, content: string): void {
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, content, { encoding: 'utf-8', mode: 0o600, flush: true });
    tightenMode(tmp, 0o600);
    renameSync(tmp, path);
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* already gone */ }
    throw err;
  }
  tightenMode(path, 0o600);
}

// ─── Credentials ─────────────────────────────────────────────────────────────

export function saveCredentials(creds: Credentials): void {
  ensureDir();
  writePrivateFile(CREDENTIALS_FILE, JSON.stringify(creds, null, 2));
}

export function loadCredentials(): Credentials | null {
  if (!existsSync(CREDENTIALS_FILE)) return null;
  try {
    const raw = readFileSync(CREDENTIALS_FILE, 'utf-8');
    return JSON.parse(raw) as Credentials;
  } catch {
    return null;
  }
}

export function clearCredentials(): void {
  try {
    if (existsSync(CREDENTIALS_FILE)) unlinkSync(CREDENTIALS_FILE);
  } catch {
    // Best-effort: if file deletion fails, overwrite with empty JSON
    writePrivateFile(CREDENTIALS_FILE, '{}');
  }
}

export function requireAuth(): Credentials {
  const creds = loadCredentials();
  if (!creds || !creds.accessToken) {
    console.error('You are not logged in. Run `minara login` first.');
    process.exit(1);
  }
  // A re-login later in this command is compared with this account (M-432)
  rememberSessionIdentity(creds.accessToken, { userId: creds.userId, email: creds.email });
  return creds;
}

// ─── Config (optional overrides) ────────────────────────────────────────────

export interface AppConfig {
  baseUrl: string;
  touchId?: boolean;
  confirmBeforeTransaction?: boolean;
  /**
   * Set (never saved) when config.json exists but could not be read or
   * parsed. Protections it may have enabled are unknown, so fund operations
   * refuse to run until the file is fixed or reset (fail closed).
   */
  loadError?: string;
}

export const DEFAULT_BASE_URL = 'https://api.minara.ai';

const DEFAULT_CONFIG: AppConfig = {
  baseUrl: DEFAULT_BASE_URL,
  confirmBeforeTransaction: true,
};

export function loadConfig(): AppConfig {
  if (!existsSync(CONFIG_FILE)) return { ...DEFAULT_CONFIG };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(CONFIG_FILE, 'utf-8'));
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { ...DEFAULT_CONFIG, loadError: `could not read ${CONFIG_FILE}: ${reason}` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ...DEFAULT_CONFIG, loadError: `${CONFIG_FILE} does not contain a JSON object` };
  }
  const { loadError: _ignored, ...stored } = parsed as Partial<AppConfig>;
  return { ...DEFAULT_CONFIG, ...stored };
}

/**
 * Message for fund operations when config.json is unreadable. Touch ID or
 * transaction confirmation may have been enabled in the damaged file, so the
 * CLI refuses rather than silently running without them.
 */
export function configLoadErrorMessage(loadError: string): string {
  return `Your Minara config is damaged (${loadError}). `
    + 'Fund operations are blocked because Touch ID / transaction confirmation settings in it cannot be read. '
    + 'Fix the file, or run `minara config` to rewrite it.';
}

export function saveConfig(config: Partial<AppConfig>): void {
  ensureDir();
  const { loadError: _ignored, ...current } = loadConfig();
  const { loadError: _ignored2, ...update } = config;
  const merged = { ...current, ...update };
  writePrivateFile(CONFIG_FILE, JSON.stringify(merged, null, 2));
}

export function getMinaraDir(): string {
  ensureDir();
  return MINARA_DIR;
}
