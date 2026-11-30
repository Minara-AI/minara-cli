import chalk from 'chalk';
import ora, { type Ora } from 'ora';
import { execFile } from 'node:child_process';
import { platform } from 'node:os';
import { select, confirm } from '@inquirer/prompts';
import type { ApiResponse, Chain } from './types.js';
import { SUPPORTED_CHAINS } from './types.js';
import { loadConfig } from './config.js';

// ─── Logging helpers ─────────────────────────────────────────────────────────

export function success(msg: string): void {
  console.log(chalk.green('✔'), msg);
}

export function info(msg: string): void {
  console.log(chalk.blue('ℹ'), msg);
}

export function warn(msg: string): void {
  console.log(chalk.yellow('⚠'), msg);
}

export function error(msg: string): void {
  console.error(chalk.red('✖'), msg);
}

// ─── Spinner ─────────────────────────────────────────────────────────────────

export function spinner(text: string): Ora {
  return ora({ text, color: 'cyan' }).start();
}

// ─── Formatting ──────────────────────────────────────────────────────────────

export function formatAmount(amount: string, currency: string): string {
  return `${amount} ${chalk.bold(currency)}`;
}

export function formatOrderSide(side: string): string {
  return side === 'buy'
    ? chalk.green.bold('BUY')
    : chalk.red.bold('SELL');
}

export function formatOrderStatus(status: string): string {
  switch (status) {
    case 'open':
      return chalk.yellow(status);
    case 'filled':
      return chalk.green(status);
    case 'partially_filled':
      return chalk.blue(status);
    case 'cancelled':
      return chalk.gray(status);
    default:
      return status;
  }
}

export function truncate(str: string, len: number): string {
  return str.length > len ? str.slice(0, len - 1) + '…' : str;
}

// ─── Terminal sanitization ───────────────────────────────────────────────────

// CSI (ESC [ … final byte), OSC (ESC ] … BEL | ESC \), and two-byte ESC sequences
// eslint-disable-next-line no-control-regex
const ANSI_SEQUENCE_RE = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[@-Z\\-_]/g;
// C0 controls (except \t and \n), DEL, C1 controls, and bidi override / isolate characters
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Strip terminal control sequences from untrusted text (token metadata, API
 * messages, chat output) so it cannot recolor, move the cursor, rewrite
 * earlier lines, set the clipboard (OSC 52) or visually reorder characters.
 *
 * - Single-line mode (default): tabs and line breaks become a space so a value
 *   cannot fake extra rows in a confirmation prompt.
 * - Multiline mode: `\n` is kept (CRLF / lone CR are normalised to `\n`).
 */
export function sanitizeTerminal(value: unknown, opts: { multiline?: boolean } = {}): string {
  let s = String(value ?? '');
  s = s.replace(ANSI_SEQUENCE_RE, '');
  s = opts.multiline ? s.replace(/\r\n?/g, '\n') : s.replace(/[\t\n\r]+/g, ' ');
  return s.replace(CONTROL_CHAR_RE, '');
}

/**
 * Recursively apply {@link sanitizeTerminal} to every string (values and keys)
 * inside an API payload before it is rendered as a table or key-value list.
 */
export function sanitizeDeep<T>(value: T): T {
  if (typeof value === 'string') return sanitizeTerminal(value) as T;
  if (Array.isArray(value)) return value.map((v) => sanitizeDeep(v)) as T;
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[sanitizeTerminal(k)] = sanitizeDeep(v);
    }
    return out as T;
  }
  return value;
}

// ─── API error handling ───────────────────────────────────────────────────────

/**
 * Check an API response and exit with a formatted error if it failed.
 * Returns the response data on success (narrowed to non-undefined).
 */
export function unwrapApi<T>(res: ApiResponse<T>, fallbackMsg: string): T {
  if (!res.success || res.data === undefined || res.data === null) {
    error(sanitizeTerminal(res.error?.message ?? fallbackMsg));
    process.exit(1);
  }
  return res.data;
}

/**
 * Check an API response for success (data may be void / not needed).
 * Exits on failure.
 */
export function assertApiOk(res: ApiResponse<unknown>, fallbackMsg: string): void {
  if (!res.success) {
    error(sanitizeTerminal(res.error?.message ?? fallbackMsg));
    process.exit(1);
  }
}

// ─── Chain selector ───────────────────────────────────────────────────────────

const COMMON_CHAINS: Chain[] = ['solana', 'ethereum', 'base', 'arbitrum', 'bsc', 'polygon', 'optimism', 'avalanche'];

/**
 * Interactive chain selector with common chains first.
 * If `compact` is true, shows all chains in one list.
 */
export async function selectChain(message = 'Select blockchain:', compact = false): Promise<Chain> {
  if (compact) {
    return select({ message, choices: SUPPORTED_CHAINS.map((c) => ({ name: c, value: c })), default: 'solana' });
  }
  const chain = await select({
    message,
    choices: [
      ...COMMON_CHAINS.map((c) => ({ name: c, value: c as string })),
      { name: '── More chains ──', value: '__more__' },
    ],
    default: 'solana',
  });
  if (chain === '__more__') {
    return select({ message: 'Select chain:', choices: SUPPORTED_CHAINS.map((c) => ({ name: c, value: c })) });
  }
  return chain as Chain;
}

// ─── Command wrapper ──────────────────────────────────────────────────────────

/**
 * Wraps a command action handler with a try/catch that catches unexpected
 * errors (network failures, prompt cancellation via Ctrl+C, etc.) and
 * prints a clean error instead of a raw stack trace.
 */
export function wrapAction<A extends unknown[]>(fn: (...args: A) => Promise<void>): (...args: A) => Promise<void> {
  return async (...args: A) => {
    try {
      await fn(...args);
    } catch (err) {
      // Ctrl+C / prompt close — exit silently
      if (err instanceof Error && (err.message.includes('closed') || err.message.includes('aborted'))) {
        console.log('');
        process.exit(130);
      }
      error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  };
}

// ─── Token lookup ─────────────────────────────────────────────────────────────

export interface TokenDisplayInfo {
  symbol?: string;
  name?: string;
  address: string;
  chain?: string;
}

const NATIVE_TOKEN_ADDRESS: Record<string, string> = {
  sol: 'So11111111111111111111111111111111111111112',
  solana: 'So11111111111111111111111111111111111111112',
};
const EVM_NATIVE = '0x' + '0'.repeat(40);

function resolveNativeAddress(chain?: string): string {
  if (!chain) return EVM_NATIVE;
  return NATIVE_TOKEN_ADDRESS[chain.toLowerCase()] ?? EVM_NATIVE;
}

const CHAIN_ALIAS: Record<string, Chain> = {
  sol: 'solana',
  eth: 'ethereum',
  arb: 'arbitrum',
  op: 'optimism',
  matic: 'polygon',
  poly: 'polygon',
  avax: 'avalanche',
  bnb: 'bsc',
  bera: 'berachain',
  // Numeric chain IDs returned by the token search API
  '101': 'solana',
  '1': 'ethereum',
  '8453': 'base',
  '42161': 'arbitrum',
  '10': 'optimism',
  '56': 'bsc',
  '137': 'polygon',
  '43114': 'avalanche',
  '81457': 'blast',
  '169': 'manta',
  '34443': 'mode',
  '146': 'sonic',
  '80094': 'berachain',
  '196': 'xlayer',
  '4200': 'merlin',
};

/**
 * Normalize a chain identifier from the token search API to a supported
 * `Chain` value used by the swap / transfer APIs.
 */
export function normalizeChain(raw?: string): Chain | undefined {
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  if ((SUPPORTED_CHAINS as readonly string[]).includes(lower)) return lower as Chain;
  return CHAIN_ALIAS[lower];
}

/**
 * Resolve a user-supplied `--chain` value (name, alias or numeric ID) to a
 * supported chain. Throws on anything unknown instead of passing it through.
 */
export function parseChainOption(raw: string): Chain {
  const chain = normalizeChain(raw.trim());
  if (!chain) {
    throw new Error(`Unsupported chain: ${sanitizeTerminal(raw)}. Supported: ${SUPPORTED_CHAINS.join(', ')}`);
  }
  return chain;
}

// Chain-agnostic placeholders used for EVM native tokens
const EVM_NATIVE_PLACEHOLDER_RE = /^0x(0{40}|e{40})$/i;

/**
 * Throw if the token's own chain is known and differs from the chain the
 * request will be sent on (e.g. `--chain ethereum` with a Base-only token).
 * EVM native-token placeholders (0x0…0 / 0xE…E) are chain-agnostic and skipped.
 */
export function assertTokenOnChain(token: TokenDisplayInfo, chain: Chain): void {
  if (EVM_NATIVE_PLACEHOLDER_RE.test(token.address)) return;
  const tokenChain = normalizeChain(token.chain);
  if (tokenChain && tokenChain !== chain) {
    const label = token.symbol ? `$${sanitizeTerminal(token.symbol)}` : sanitizeTerminal(token.address);
    throw new Error(
      `${label} (${sanitizeTerminal(token.address)}) is on ${displayChain(tokenChain)}, not ${displayChain(chain)}. ` +
      'Pick the token on the intended chain or change --chain.',
    );
  }
}

/** Capitalize chain name for display (e.g. "solana" → "Solana", "bsc" → "BSC"). */
function displayChain(raw?: string): string {
  const name = normalizeChain(raw) ?? raw ?? 'unknown';
  if (name === 'bsc') return 'BSC';
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Lower = cheaper gas. Used to sort chain choices so the cheapest is first. */
const CHAIN_GAS_RANK: Record<string, number> = {
  sol: 1, solana: 1, '101': 1,
  base: 2, '8453': 2,
  arbitrum: 3, arb: 3, '42161': 3,
  optimism: 4, op: 4, '10': 4,
  bsc: 5, bnb: 5, '56': 5,
  polygon: 6, matic: 6, poly: 6, '137': 6,
  sonic: 7, '146': 7,
  avalanche: 8, avax: 8, '43114': 8,
  berachain: 9, bera: 9, '80094': 9,
  blast: 10, '81457': 10,
  manta: 11, '169': 11,
  mode: 12, '34443': 12,
  ethereum: 50, eth: 50, '1': 50,
};

function chainGasRank(chain?: string): number {
  if (!chain) return 99;
  return CHAIN_GAS_RANK[chain.toLowerCase()] ?? 30;
}

/**
 * Look up token metadata by address, ticker, or name.
 *
 * - Input starting with `$` (e.g. `$BONK`) is treated as an exact ticker
 *   search. Results are filtered to those whose symbol matches (case-insensitive).
 * - Otherwise the raw input is sent to the search API and may match by
 *   address, ticker, or name.
 *
 * When multiple candidates remain the user is prompted to disambiguate.
 * The returned `address` is always the resolved contract address.
 */
export async function lookupToken(tokenInput: string): Promise<TokenDisplayInfo> {
  const isTicker = tokenInput.startsWith('$');
  const keyword = isTicker ? tokenInput.slice(1) : tokenInput;

  const spin = spinner('Looking up token…');
  try {
    const { searchTokens } = await import('./api/tokens.js');
    const res = await searchTokens(keyword);
    spin.stop();

    if (!res.success) {
      throw new Error(res.error?.message ?? 'Failed to lookup token');
    }
    if (!res.data || res.data.length === 0) {
      throw new Error(`Unknown token: ${tokenInput}`);
    }

    // Token symbol / name are third-party metadata — strip control sequences
    // before they reach any prompt or confirmation screen.
    let tokens = res.data.map((t) => ({
      ...t,
      symbol: t.symbol === undefined || t.symbol === null ? t.symbol : sanitizeTerminal(t.symbol),
      name: t.name === undefined || t.name === null ? t.name : sanitizeTerminal(t.name),
    }));

    if (isTicker) {
      const filtered = tokens.filter(
        (t) => t.symbol?.toLowerCase() === keyword.toLowerCase(),
      );
      if (filtered.length > 0) tokens = filtered;
    }

    if (!isTicker) {
      const exact = tokens.find(
        (t) => t.address?.toLowerCase() === keyword.toLowerCase(),
      );
      if (exact) {
        return { symbol: exact.symbol, name: exact.name ?? displayChain(exact.chain), address: exact.address ?? resolveNativeAddress(exact.chain), chain: exact.chain };
      }
    }

    if (tokens.length === 1) {
      const t = tokens[0];
      return { symbol: t.symbol, name: t.name ?? displayChain(t.chain), address: t.address ?? resolveNativeAddress(t.chain), chain: t.chain };
    }

    // Check if all results share the same symbol → multi-chain scenario
    const uniqueSymbols = new Set(tokens.map((t) => t.symbol?.toLowerCase()));
    if (uniqueSymbols.size === 1) {
      const sorted = [...tokens].sort((a, b) => chainGasRank(a.chain) - chainGasRank(b.chain));
      info(`$${sorted[0].symbol} is available on ${sorted.length} chains`);
      const selected = await select<typeof sorted[number]>({
        message: 'Select chain:',
        choices: sorted.map((t, i) => {
          const chainName = displayChain(t.chain);
          const addr = t.address
            ? chalk.dim(` · ${t.address.slice(0, 10)}…${t.address.slice(-6)}`)
            : chalk.dim(' · native token');
          const tag = i === 0 ? chalk.green(' (lowest gas)') : '';
          return { name: `${chalk.cyan(chainName)}${tag}${addr}`, value: t };
        }),
      });
      return {
        symbol: selected.symbol,
        name: selected.name ?? displayChain(selected.chain),
        address: selected.address ?? resolveNativeAddress(selected.chain),
        chain: selected.chain,
      };
    }

    info(`Found ${tokens.length} tokens matching "${tokenInput}"`);
    const selected = await select<typeof tokens[number]>({
      message: 'Select the correct token:',
      choices: tokens.map((t) => {
        const sym = t.symbol ? chalk.bold('$' + t.symbol) : '?';
        const chainName = displayChain(t.chain);
        const label = t.name || chainName;
        const desc = label ? ` — ${label}` : '';
        const chainTag = chainName && chainName !== label ? chalk.dim(` [${chainName}]`) : '';
        const addr = t.address ? `\n    ${chalk.yellow(t.address)}` : chalk.dim('\n    (native token)');
        return { name: `${sym}${desc}${chainTag}${addr}`, value: t };
      }),
    });
    return {
      symbol: selected.symbol,
      name: selected.name ?? displayChain(selected.chain),
      address: selected.address ?? resolveNativeAddress(selected.chain),
      chain: selected.chain,
    };
  } catch (err) {
    spin.stop();
    throw err;
  }
}

/**
 * Format token info for display: "$BONK — Bonk" or just the address when
 * symbol/name are unavailable.
 */
export function formatTokenLabel(token: TokenDisplayInfo): string {
  if (!token.symbol) return chalk.yellow(sanitizeTerminal(token.address));
  const ticker = chalk.bold('$' + sanitizeTerminal(token.symbol));
  return token.name ? `${ticker} ${chalk.dim('—')} ${sanitizeTerminal(token.name)}` : ticker;
}

// ─── Transaction confirmation ─────────────────────────────────────────────────

export interface TransactionDetails {
  chain?: string;
  side?: string;
  amount?: string;
  destination?: string;
  /** Extra labelled rows (e.g. wallet, leverage, margin mode). */
  extra?: [label: string, value: string][];
}

/**
 * Prompt the user for a second confirmation before executing a fund-related
 * operation. Controlled by `confirmBeforeTransaction` in config (default:
 * enabled). Callers decide whether `-y` skips this prompt; Touch ID (when
 * enabled) is enforced separately via `requireTouchId()`.
 *
 * All values are passed through {@link sanitizeTerminal} before printing.
 *
 * @param description  Short one-line summary of the operation.
 * @param token        Optional token metadata to highlight in the prompt.
 *
 * Exits the process if the user declines.
 */
export async function requireTransactionConfirmation(
  description: string,
  token?: TokenDisplayInfo,
  details?: TransactionDetails,
): Promise<void> {
  const config = loadConfig();
  if (config.confirmBeforeTransaction === false) {
    warn('Transaction confirmation is disabled in config (`minara config` to re-enable).');
    return;
  }

  const clean = (v: unknown) => sanitizeTerminal(v);

  console.log('');
  console.log(chalk.yellow('⚠'), chalk.bold('Transaction confirmation'));
  if (details?.chain) {
    console.log(chalk.dim('  Chain    : ') + chalk.cyan(clean(details.chain)));
  }
  if (token) {
    const ticker = token.symbol ? '$' + clean(token.symbol) : undefined;
    const label = [ticker, token.name ? clean(token.name) : undefined].filter(Boolean).join(' — ');
    console.log(chalk.dim('  Token    : ') + (label ? chalk.bold(label) : chalk.dim('Unknown token')));
    console.log(chalk.dim('  Address  : ') + chalk.yellow(clean(token.address)));
  }
  if (details?.side) {
    const side = clean(details.side);
    const s = side.toLowerCase();
    const colored = s === 'buy' ? chalk.green.bold(side.toUpperCase()) : chalk.red.bold(side.toUpperCase());
    console.log(chalk.dim('  Side     : ') + colored);
  }
  if (details?.amount) {
    console.log(chalk.dim('  Amount   : ') + chalk.bold(clean(details.amount)));
  }
  if (details?.destination) {
    console.log(chalk.dim('  To       : ') + chalk.yellow(clean(details.destination)));
  }
  for (const [label, value] of details?.extra ?? []) {
    console.log(chalk.dim(`  ${clean(label).padEnd(9)}: `) + chalk.bold(clean(value)));
  }
  console.log(chalk.dim(`  Action   : ${clean(description)}`));
  console.log('');

  const ok = await confirm({
    message: 'Are you sure you want to proceed?',
    default: false,
  });
  if (!ok) {
    console.log(chalk.dim('Operation cancelled.'));
    process.exit(0);
  }
}

// ─── Address validation ──────────────────────────────────────────────────────

const SOLANA_ADDR_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const EVM_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

/**
 * Validate a blockchain address based on the target chain.
 * Returns `true` on success or an error message string on failure.
 */
export function validateAddress(address: string, chain?: string): true | string {
  const v = address.trim();
  if (!v) return 'Address is required';

  const c = chain?.toLowerCase();
  if (c === 'solana' || c === 'sol' || c === '101') {
    if (!SOLANA_ADDR_RE.test(v)) return 'Invalid Solana address (expected base58, 32–44 chars)';
    return true;
  }
  if (c && c !== 'solana') {
    if (!EVM_ADDR_RE.test(v)) return 'Invalid EVM address (expected 0x + 40 hex chars)';
    return true;
  }
  // Unknown chain — accept either format
  if (!SOLANA_ADDR_RE.test(v) && !EVM_ADDR_RE.test(v)) {
    return 'Invalid address format';
  }
  return true;
}

// ─── Browser ──────────────────────────────────────────────────────────────────

/**
 * Return the normalised URL if it is safe to hand to the OS browser opener
 * (https, or http on a loopback host), otherwise `null`.
 */
export function safeBrowserUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) return null;
  return parsed.toString();
}

/**
 * Open a URL in the user's default browser (cross-platform).
 *
 * Only https URLs (or http on loopback) are opened. On Windows the URL is
 * passed to `rundll32 url.dll,FileProtocolHandler` instead of `cmd /c start`,
 * because cmd.exe would interpret `&`, `|`, `^` etc. inside a server-supplied
 * URL as shell syntax.
 */
export function openBrowser(url: string): void {
  const safeUrl = safeBrowserUrl(url);
  if (!safeUrl) {
    console.log(chalk.yellow('⚠'), 'Refusing to open a non-HTTPS link automatically:');
    console.log(chalk.dim(`  ${sanitizeTerminal(url)}`));
    return;
  }
  url = safeUrl;

  const plat = platform();
  let cmd: string;
  let args: string[];

  if (plat === 'darwin') {
    cmd = 'open';
    args = [url];
  } else if (plat === 'win32') {
    cmd = 'rundll32';
    args = ['url.dll,FileProtocolHandler', url];
  } else {
    cmd = 'xdg-open';
    args = [url];
  }

  execFile(cmd, args, (err) => {
    if (err) {
      console.log(chalk.dim(`Could not open browser automatically. Please open this URL manually:`));
      console.log(chalk.cyan(url));
    }
  });
}
