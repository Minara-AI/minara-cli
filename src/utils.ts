import chalk from 'chalk';
import ora, { type Ora } from 'ora';
import { execFile } from 'node:child_process';
import { platform } from 'node:os';
import { select, confirm } from '@inquirer/prompts';
import type { ApiResponse, Chain } from './types.js';
import { sanitizeTerminal } from './sanitize.js';
import { SUPPORTED_CHAINS } from './types.js';
import { loadConfig, configLoadErrorMessage } from './config.js';
import { noteTransactionConfirmed } from './session.js';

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

// ─── Terminal sanitization (see sanitize.ts) ─────────────────────────────────

export { sanitizeTerminal, sanitizeDeep } from './sanitize.js';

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

// Placeholders for "the native token of the chain the request is sent on"
const EVM_NATIVE_PLACEHOLDER_RE = /^0x(0{40}|e{40})$/i;

export function isEvmNativePlaceholder(address?: string | null): boolean {
  return !!address && EVM_NATIVE_PLACEHOLDER_RE.test(address);
}

/** Native token symbol(s) per chain. */
export const NATIVE_SYMBOLS: Partial<Record<Chain, readonly string[]>> = {
  ethereum: ['ETH'], base: ['ETH'], arbitrum: ['ETH'], optimism: ['ETH'],
  blast: ['ETH'], manta: ['ETH'], mode: ['ETH'],
  polygon: ['POL', 'MATIC'], polymarket: ['POL', 'MATIC'],
  avalanche: ['AVAX'], bsc: ['BNB'], berachain: ['BERA'], sonic: ['S'],
  conflux: ['CFX'], merlin: ['BTC'], monad: ['MON'], xlayer: ['OKB'],
  solana: ['SOL'],
};

/**
 * Whether an EVM native placeholder entry (0x0…0 / 0xE…E) may be used on
 * `chain`. The placeholder always executes as the native token of the chain
 * the request is sent on, so the entry is only accepted when its symbol is
 * that native token — ETH listed on Ethereum may be used on Base, but $POL
 * must never be shown for a request that would spend ETH on Base (M-365).
 * Without a symbol, only an entry listed on that same chain is trusted.
 * EVM placeholders are never valid on Solana.
 */
/** Whether `symbol` is the native coin of `chain` (e.g. SOL on Solana). */
export function isNativeSymbolOf(symbol: string | null | undefined, chain: string | null | undefined): boolean {
  const c = normalizeChain(chain ?? undefined);
  const sym = symbol?.trim().toUpperCase();
  return !!c && !!sym && (NATIVE_SYMBOLS[c] ?? []).includes(sym);
}

export function placeholderFitsChain(token: { symbol?: string | null; chain?: string | null }, chain: Chain): boolean {
  if (chain === 'solana') return false;
  const sym = token.symbol?.trim().toUpperCase();
  if (sym) return (NATIVE_SYMBOLS[chain] ?? []).includes(sym);
  return normalizeChain(token.chain ?? undefined) === chain;
}

/**
 * Throw if the token's own chain is known and differs from the chain the
 * request will be sent on (e.g. `--chain ethereum` with a Base-only token).
 * An EVM native placeholder (0x0…0 / 0xE…E) is accepted only when it stands
 * for the native token of that chain (see {@link placeholderFitsChain}).
 */
export function assertTokenOnChain(token: TokenDisplayInfo, chain: Chain): void {
  if (isEvmNativePlaceholder(token.address)) {
    if (placeholderFitsChain(token, chain)) return;
    const label = token.symbol ? `$${sanitizeTerminal(token.symbol)}` : 'This native-token placeholder';
    const natives = (NATIVE_SYMBOLS[chain] ?? []).map((n) => `$${n}`).join(' / ') || 'its own native token';
    throw new Error(
      `${label} (${sanitizeTerminal(token.address)}) would execute as the native token of ${displayChain(chain)} `
      + `(${natives}), not ${label}. Pick the token on the intended chain or change --chain.`,
    );
  }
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
 * In a same-symbol picker, a token with a market cap below this share of the
 * largest candidate (or with no market cap) is flagged as a likely lookalike
 * and listed last, on whatever chain it is (M-432).
 */
export const LOOKALIKE_MCAP_RATIO = 0.01;
/** A token at or above this market cap is not flagged only because --chain removed a larger one. */
export const LOOKALIKE_SHADOW_MAX_MCAP = 10_000_000;

// Third-party token metadata is shown in prompts, confirmations and agent
// context: cap its length so it can't carry long injected text (M-199).
export const TOKEN_SYMBOL_MAX = 24;
export const TOKEN_NAME_MAX = 64;

/** Sanitize + length-cap a third-party token symbol / name for display. */
export function cleanTokenText(value: unknown, max: number): string {
  return truncate(sanitizeTerminal(value), max);
}

function formatCompactUsd(n: unknown): string {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return 'n/a';
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
  return `$${v.toFixed(0)}`;
}

export interface LookupTokenOptions {
  /** Only consider candidates on this chain (already chosen by the user or via --chain). */
  chain?: Chain;
}

/**
 * Look up token metadata by address, ticker, or name.
 *
 * - Input starting with `$` (e.g. `$BONK`) is an exact ticker search: only
 *   results whose symbol matches exactly are considered. If none match, this
 *   throws instead of falling back to fuzzy results (M-191 / M-291).
 * - Otherwise the raw input is sent to the search API and may match by
 *   address, ticker, or name. A single result is only accepted silently when
 *   its address or symbol matches the input exactly.
 * - When `opts.chain` is given, candidates on other chains are dropped. An
 *   EVM native placeholder (0x0…0 / 0xE…E) is kept only when its symbol is
 *   that chain's native token, and is then shown on that chain; typing the
 *   placeholder itself resolves to the chain's native token directly.
 *
 * - A result without an address is only kept when it is its chain's native
 *   coin; it is never turned into the native token's address (M-457).
 *
 * When several candidates remain the user is prompted to pick one. Choices
 * show the full contract address and market cap, sorted by chain gas cost
 * and then market cap. When the candidates share one symbol, a token with an
 * unknown market cap or one under 1% of the largest is flagged as a likely
 * lookalike, whatever its chain (M-432). With a chain, a token is also flagged
 * when the chain filter removed a token with the same symbol over 100× larger
 * and its own market cap is unknown or under $10M (M-457). Native coins are
 * never flagged. Flagged tokens are listed last and never accepted silently;
 * when every candidate is flagged and there is no terminal, the lookup fails
 * so the user passes the contract address. Warnings are shown when one chain
 * has several tokens with the symbol and when the symbol spans several chains.
 */
export async function lookupToken(tokenInput: string, opts: LookupTokenOptions = {}): Promise<TokenDisplayInfo> {
  const trimmed = tokenInput.trim();
  const isTicker = trimmed.startsWith('$');
  const keyword = isTicker ? trimmed.slice(1) : trimmed;
  const kw = keyword.toLowerCase();
  const wantChain = opts.chain;

  // An explicit native placeholder (0x0…0 / 0xE…E) with a known chain means
  // "the native token of that chain": resolve it directly instead of picking
  // another chain's native entry from the search results (M-365).
  if (!isTicker && wantChain && isEvmNativePlaceholder(keyword)) {
    if (wantChain === 'solana') {
      throw new Error(
        `${sanitizeTerminal(keyword)} is an EVM native-token placeholder and is not valid on Solana. `
        + `Use $SOL or ${resolveNativeAddress('solana')}.`,
      );
    }
    const native = NATIVE_SYMBOLS[wantChain]?.[0];
    return {
      symbol: native,
      name: `${displayChain(wantChain)} native token`,
      address: keyword,
      chain: wantChain,
    };
  }

  const spin = spinner('Looking up token…');
  try {
    const { searchTokens } = await import('./api/tokens.js');
    const res = await searchTokens(keyword);
    spin.stop();

    if (!res.success) {
      throw new Error(res.error?.message ?? 'Failed to lookup token');
    }
    if (!res.data || res.data.length === 0) {
      throw new Error(`Unknown token: ${sanitizeTerminal(tokenInput)}`);
    }

    // Token symbol / name are third-party metadata — strip control sequences
    // and cap their length before they reach any prompt or confirmation.
    let tokens = res.data.map((t) => ({
      ...t,
      symbol: t.symbol === undefined || t.symbol === null ? t.symbol : cleanTokenText(t.symbol, TOKEN_SYMBOL_MAX),
      name: t.name === undefined || t.name === null ? t.name : cleanTokenText(t.name, TOKEN_NAME_MAX),
    }));

    // A result without an address may only stand for its chain's native coin.
    // Anything else would be executed as the native token (e.g. SOL) while
    // the confirmation shows another symbol, so drop it (M-457).
    const withoutAddress = tokens.filter((t) => !t.address && !isNativeSymbolOf(t.symbol, t.chain));
    if (withoutAddress.length > 0) {
      tokens = tokens.filter((t) => !withoutAddress.includes(t));
      if (tokens.length === 0) {
        throw new Error(
          `${sanitizeTerminal(withoutAddress[0].symbol ?? trimmed)}: the search returned no contract address — use the contract address.`,
        );
      }
    }

    // A native placeholder executes on the requested chain: show and rank it there
    const chainOf = (t: typeof tokens[number]) =>
      (wantChain && isEvmNativePlaceholder(t.address) ? wantChain : t.chain);
    const toInfo = (t: typeof tokens[number]): TokenDisplayInfo => {
      const chain = chainOf(t);
      return {
        symbol: t.symbol,
        name: t.name ?? displayChain(chain),
        address: t.address ?? resolveNativeAddress(chain),
        chain,
      };
    };
    const onWantedChain = (t: typeof tokens[number]) => {
      if (!wantChain) return true;
      // Another chain's native placeholder only fits when it is the same coin
      if (isEvmNativePlaceholder(t.address)) return placeholderFitsChain(t, wantChain);
      return normalizeChain(t.chain) === wantChain;
    };
    const chainList = (list: typeof tokens) =>
      [...new Set(list.map((t) => displayChain(t.chain)).filter(Boolean))].join(', ');

    // ── Exact ticker: never fall back to fuzzy matches ──────────────────
    if (isTicker) {
      const exactSym = tokens.filter((t) => t.symbol?.toLowerCase() === kw);
      if (exactSym.length === 0) {
        const similar = tokens.slice(0, 5)
          .map((t) => `$${t.symbol ?? '?'} (${displayChain(t.chain) || 'unknown chain'})`)
          .join(', ');
        throw new Error(
          `No token with the exact symbol $${sanitizeTerminal(keyword)} was found.`
          + (similar ? ` Similar results: ${similar}.` : '')
          + ' Use the contract address to be sure.',
        );
      }
      tokens = exactSym;
    }

    const mcapOf = (t: typeof tokens[number]) => {
      const v = Number(t.marketCap);
      return Number.isFinite(v) && v > 0 ? v : -1;
    };
    // The search reports native coins (ETH, BNB …) with market cap 0: a
    // native coin is the real asset of its chain, never a lookalike.
    // An EVM placeholder (0x0…0 / 0xE…E) has no contract: it is always the
    // native coin of the chain the request is sent on.
    const isNativeCoin = (t: typeof tokens[number]) => {
      if (isEvmNativePlaceholder(t.address)) return true;
      if (!isNativeSymbolOf(t.symbol, t.chain)) return false;
      const c = normalizeChain(t.chain ?? undefined);
      return !t.address || (!!c && t.address === NATIVE_TOKEN_ADDRESS[c]);
    };
    const beforeChainFilter = tokens;

    // ── Restrict to the chain the user already chose ────────────────────
    if (wantChain) {
      const filtered = tokens.filter(onWantedChain);
      if (filtered.length === 0) {
        throw new Error(
          `${sanitizeTerminal(trimmed)} was not found on ${displayChain(wantChain)}`
          + (chainList(tokens) ? ` (found on: ${chainList(tokens)})` : '')
          + '. Pick the token on the intended chain or change the chain.',
        );
      }
      tokens = filtered;
    }
    const removedByChain = wantChain ? beforeChainFilter.filter((t) => !onWantedChain(t)) : [];

    // ── Exact address match (prefer the requested chain) ────────────────
    if (!isTicker) {
      const exact = tokens.filter((t) => t.address?.toLowerCase() === kw);
      if (exact.length === 1) return toInfo(exact[0]);
      if (exact.length > 1) tokens = exact; // same address on several chains → let the user pick
    }

    // ── Likely lookalikes ────────────────────────────────────────────────
    // Anyone can deploy a token with a popular symbol on a cheap chain.
    // (1) When the candidates share one symbol, one whose market cap is
    //     unknown or under LOOKALIKE_MCAP_RATIO of the largest is a likely
    //     lookalike on every chain, not just the chain of the real token (M-432).
    // (2) --chain may have removed the real token: a token is also flagged
    //     when a token with the same symbol on another chain is over
    //     1 / LOOKALIKE_MCAP_RATIO times larger AND its own market cap is
    //     unknown or under LOOKALIKE_SHADOW_MAX_MCAP (M-457). The cap keeps
    //     bridged USDC / USDT / WETH on smaller chains usable.
    // Native coins are never flagged. A flagged token is listed last,
    // labelled, never tagged "lowest gas" and never accepted silently.
    const mcap = mcapOf;
    const sameSymbol = new Set(tokens.map((t) => t.symbol?.toLowerCase())).size === 1;
    const maxMcap = Math.max(...tokens.map(mcap));
    const shown = tokens;
    const lookalike = (t: typeof tokens[number]) =>
      !isNativeCoin(t) && sameSymbol && shown.length > 1 && maxMcap > 0 && mcap(t) < maxMcap * LOOKALIKE_MCAP_RATIO;
    const shadowedBy = (t: typeof tokens[number]) => {
      const sym = t.symbol?.toLowerCase();
      if (!sym || isNativeCoin(t) || mcap(t) >= LOOKALIKE_SHADOW_MAX_MCAP) return undefined;
      const larger = removedByChain.filter(
        (p) => p.symbol?.toLowerCase() === sym && mcap(p) > 0 && mcap(t) < mcap(p) * LOOKALIKE_MCAP_RATIO,
      );
      return larger.length > 0 ? larger.reduce((a, b) => (mcap(b) > mcap(a) ? b : a)) : undefined;
    };
    const flagged = (t: typeof tokens[number]) => lookalike(t) || !!shadowedBy(t);

    // ── Single result: only accept silently on an exact symbol/address match
    // that is not a likely lookalike of a larger token on another chain
    if (tokens.length === 1) {
      const t = tokens[0];
      if ((t.symbol?.toLowerCase() === kw || t.address?.toLowerCase() === kw) && !flagged(t)) {
        return toInfo(t);
      }
      // otherwise fall through and show it for explicit confirmation
    }

    // ── Pick from candidates ─────────────────────────────────────────────
    const chainKey = (t: typeof tokens[number]) => normalizeChain(chainOf(t)) ?? String(chainOf(t) ?? '');
    const sorted = [...tokens].sort(
      (a, b) => Number(flagged(a)) - Number(flagged(b))
        || chainGasRank(chainOf(a)) - chainGasRank(chainOf(b))
        || mcap(b) - mcap(a),
    );
    const perChain = new Map<string, number>();
    for (const t of sorted) perChain.set(chainKey(t), (perChain.get(chainKey(t)) ?? 0) + 1);
    const crowded = [...perChain.entries()].filter(([, n]) => n > 1);
    const lookalikes = sorted.filter(flagged);

    if (sameSymbol && sorted.length > 1) {
      info(`$${sorted[0].symbol} matches ${sorted.length} tokens`);
    } else {
      info(`Found ${sorted.length} token${sorted.length === 1 ? '' : 's'} matching "${sanitizeTerminal(trimmed)}"`);
    }
    for (const [c, n] of crowded) {
      warn(`${n} different tokens use this symbol on ${displayChain(c)} — check the full contract address and market cap.`);
    }
    if (sameSymbol && perChain.size > 1) {
      warn(`This symbol is used on ${perChain.size} chains. Tokens with the same symbol on different chains can be unrelated — check the chain, market cap and full address.`);
    }
    if (lookalikes.length > 0) {
      warn(`${lookalikes.length} of these ${lookalikes.length === 1 ? 'has' : 'have'} an unknown market cap or one under ${LOOKALIKE_MCAP_RATIO * 100}% of the largest — likely lookalike${lookalikes.length === 1 ? '' : 's'}, listed last.`);
      // The larger token was removed by --chain and no unflagged token with
      // that symbol is left on this chain: name where the larger one is
      const shadowed = lookalikes.find((t) => shadowedBy(t)
        && !sorted.some((o) => !flagged(o) && o.symbol?.toLowerCase() === t.symbol?.toLowerCase()));
      const top = shadowed && shadowedBy(shadowed);
      if (shadowed && top) {
        warn(`The largest $${sanitizeTerminal(top.symbol ?? '')} is on ${displayChain(top.chain)} (MC ${formatCompactUsd(top.marketCap)}), not on ${displayChain(chainOf(shadowed))}.`);
      }
      // Nothing safe to default to: without a terminal, refuse
      if (lookalikes.length === sorted.length && !process.stdin.isTTY) {
        throw new Error(
          `${sanitizeTerminal(trimmed)} may be a lookalike token${wantChain ? ` on ${displayChain(wantChain)}` : ''}. `
          + 'Pass the contract address of the token you mean instead.',
        );
      }
    }

    const first = sorted[0];
    const firstChainUnique = (perChain.get(chainKey(first)) ?? 0) === 1;
    const selected = await select<typeof sorted[number]>({
      message: sameSymbol ? 'Select token (check the contract address):' : 'Select the correct token:',
      choices: sorted.map((t, i) => {
        const sym = t.symbol ? chalk.bold('$' + t.symbol) : '?';
        const chainName = displayChain(chainOf(t));
        const name = t.name ? ` — ${t.name}` : '';
        const tag = flagged(t)
          ? chalk.red(' ⚠ possible lookalike (small or unknown market cap)')
          : sameSymbol && i === 0 && firstChainUnique ? chalk.green(' (lowest gas)') : '';
        const addr = t.address ? chalk.yellow(sanitizeTerminal(t.address)) : chalk.dim('(native token)');
        const mc = chalk.dim(`MC ${formatCompactUsd(t.marketCap)}`);
        return { name: `${sym}${name} ${chalk.cyan(`[${chainName}]`)}${tag}  ${mc}\n    ${addr}`, value: t };
      }),
    });
    return toInfo(selected);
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
  const ticker = chalk.bold('$' + cleanTokenText(token.symbol, TOKEN_SYMBOL_MAX));
  return token.name ? `${ticker} ${chalk.dim('—')} ${cleanTokenText(token.name, TOKEN_NAME_MAX)}` : ticker;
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
  if (config.loadError) {
    // Confirmation may be enabled in the damaged file: fail closed
    throw new Error(configLoadErrorMessage(config.loadError));
  }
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
    const ticker = token.symbol ? '$' + cleanTokenText(token.symbol, TOKEN_SYMBOL_MAX) : undefined;
    const label = [ticker, token.name ? cleanTokenText(token.name, TOKEN_NAME_MAX) : undefined].filter(Boolean).join(' — ');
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
  // Writes after a re-login need a confirmation given after it (M-432)
  noteTransactionConfirmed();
}

// ─── Address validation ──────────────────────────────────────────────────────

const SOLANA_ADDR_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const EVM_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** Decode a base58 string to bytes, or `null` if it contains non-base58 characters. */
export function base58Decode(value: string): Uint8Array | null {
  const bytes: number[] = [];
  for (const ch of value) {
    let carry = BASE58_ALPHABET.indexOf(ch);
    if (carry < 0) return null;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  // Each leading '1' encodes a leading zero byte
  for (let i = 0; i < value.length && value[i] === '1'; i++) bytes.push(0);
  return Uint8Array.from(bytes.reverse());
}

/**
 * A Solana address is the base58 encoding of a 32-byte public key. Checking
 * the decoded length rejects strings that only look like base58 (wrong
 * length, typos that change the length, pasted fragments). Solana addresses
 * have no checksum, so some mistyped addresses still decode to 32 bytes: the
 * full address is always shown in the confirmation for the user to check.
 */
export function isSolanaAddress(value: string): boolean {
  if (!SOLANA_ADDR_RE.test(value)) return false;
  return base58Decode(value)?.length === 32;
}

// ed25519: p = 2^255 - 19, d = -121665 / 121666 mod p
const ED_P = (1n << 255n) - 19n;
function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}
const ED_D = ((-121665n * modPow(121666n, ED_P - 2n, ED_P)) % ED_P + ED_P) % ED_P;

/**
 * Whether 32 bytes decode to a point on the ed25519 curve, i.e. could be a
 * wallet's public key. Program-derived addresses (multisig vaults, program
 * accounts) are deliberately off the curve, so this is only a hint.
 */
export function isOnEd25519Curve(bytes: Uint8Array): boolean {
  if (bytes.length !== 32) return false;
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? bytes[i] & 0x7f : bytes[i]);
  const sign = bytes[31] >> 7;
  if (y >= ED_P) return false;
  const y2 = (y * y) % ED_P;
  const u = (y2 - 1n + ED_P) % ED_P;
  const v = (ED_D * y2 + 1n) % ED_P;
  const x2 = (u * modPow(v, ED_P - 2n, ED_P)) % ED_P;
  if (x2 === 0n) return sign === 0;
  // x^2 must be a quadratic residue (Euler's criterion)
  return modPow(x2, (ED_P - 1n) / 2n, ED_P) === 1n;
}

/**
 * Non-blocking warning for a recipient that passed {@link validateAddress}
 * but looks unusual. Returns `undefined` when there is nothing to flag.
 */
export function recipientAddressWarning(address: string, chain?: string): string | undefined {
  const c = chain?.toLowerCase();
  if (c !== 'solana' && c !== 'sol' && c !== '101') return undefined;
  const bytes = base58Decode(address.trim());
  if (!bytes || bytes.length !== 32 || isOnEd25519Curve(bytes)) return undefined;
  return 'This Solana address is not a wallet public key. It may be a program-derived address '
    + '(e.g. a multisig vault) or a mistyped / truncated address. Check every character before confirming.';
}

/**
 * Validate a blockchain address based on the target chain.
 * Returns `true` on success or an error message string on failure.
 */
export function validateAddress(address: string, chain?: string): true | string {
  const v = address.trim();
  if (!v) return 'Address is required';

  const c = chain?.toLowerCase();
  if (c === 'solana' || c === 'sol' || c === '101') {
    if (!isSolanaAddress(v)) return 'Invalid Solana address (expected a base58-encoded 32-byte public key)';
    return true;
  }
  if (c && c !== 'solana') {
    if (!EVM_ADDR_RE.test(v)) return 'Invalid EVM address (expected 0x + 40 hex chars)';
    return true;
  }
  // Unknown chain — accept either format
  if (!isSolanaAddress(v) && !EVM_ADDR_RE.test(v)) {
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
