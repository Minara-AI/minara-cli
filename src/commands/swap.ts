import { Command } from 'commander';
import { input, select } from '@inquirer/prompts';
import chalk from 'chalk';
import { swaps, swapsSimulate } from '../api/crosschain.js';
import { get } from '../api/client.js';
import { requireAuth } from '../config.js';
import { success, info, warn, spinner, assertApiOk, wrapAction, requireTransactionConfirmation, lookupToken, normalizeChain, assertTokenOnChain } from '../utils.js';
import { requireTouchId } from '../touchid.js';
import { printTxResult, printSwapSimulation, isRawJson } from '../formatters.js';
import type { SwapSide, Chain, CrossChainSwapsSimulateItem } from '../types.js';

/** Default upper bounds for the quote; override with --max-slippage / --max-price-impact. */
export const DEFAULT_MAX_SLIPPAGE_PCT = 10;
export const DEFAULT_MAX_PRICE_IMPACT_PCT = 10;

/**
 * Why a quote should not be executed, or null if it is within bounds.
 *
 * The swap endpoint takes no slippage or minimum-output parameter, so the CLI
 * cannot bind execution to the quote. What it can do is refuse to send a swap
 * whose quoted slippage tolerance or price impact is beyond the user's limit.
 */
export function quoteLimitError(
  item: CrossChainSwapsSimulateItem,
  limits: { maxSlippagePct: number; maxPriceImpactPct: number },
): string | null {
  if ('error' in item) return `the quote failed: ${item.message ?? item.error}`;
  const slippagePct = Number(item.slippageBps) / 100;
  if (Number.isFinite(slippagePct) && slippagePct > limits.maxSlippagePct) {
    return `quoted slippage tolerance ${slippagePct}% is above the ${limits.maxSlippagePct}% limit (--max-slippage)`;
  }
  const impact = Number(item.priceImpact);
  // -1 means "negligible / not computed"
  if (item.priceImpact !== null && item.priceImpact !== undefined && Number.isFinite(impact) && impact !== -1
      && Math.abs(impact) > limits.maxPriceImpactPct) {
    return `quoted price impact ${impact}% is above the ${limits.maxPriceImpactPct}% limit (--max-price-impact)`;
  }
  return null;
}

function parsePercentOption(value: string | undefined, flag: string, fallback: number): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!/^\d+(\.\d+)?$/.test(value.trim()) || !(n > 0) || n > 100) {
    throw new Error(`${flag} must be a percentage between 0 and 100`);
  }
  return n;
}

export const swapCommand = new Command('swap')
  .description('Swap tokens (cross-chain spot trading)')
  .option('-s, --side <side>', 'buy or sell')
  .option('-t, --token <address|ticker>', 'Token contract address or ticker symbol')
  .option('-a, --amount <amount>', 'USD amount (buy) or token amount (sell)')
  .option('-c, --chain <chain>', 'Blockchain (ethereum, base, solana, etc.)')
  .option('-y, --yes', 'Skip confirmation')
  .option('--dry-run', 'Simulate without executing')
  .option('--max-slippage <percent>', `Refuse quotes with a slippage tolerance above this (default ${DEFAULT_MAX_SLIPPAGE_PCT})`)
  .option('--max-price-impact <percent>', `Refuse quotes with a price impact above this (default ${DEFAULT_MAX_PRICE_IMPACT_PCT})`)
  .action(wrapAction(async (opts) => {
    const creds = requireAuth();
    const limits = {
      maxSlippagePct: parsePercentOption(opts.maxSlippage, '--max-slippage', DEFAULT_MAX_SLIPPAGE_PCT),
      maxPriceImpactPct: parsePercentOption(opts.maxPriceImpact, '--max-price-impact', DEFAULT_MAX_PRICE_IMPACT_PCT),
    };

    // ── 0. Validate CLI options early ────────────────────────────────────
    if (opts.amount) {
      const amountNum = parseFloat(opts.amount);
      if (opts.amount.toLowerCase() !== 'all' && (isNaN(amountNum) || amountNum <= 0)) {
        throw new Error('Amount must be a positive number');
      }
    }

    if (opts.side !== undefined && !['buy', 'sell'].includes(String(opts.side).toLowerCase())) {
      throw new Error(`Invalid side: ${opts.side}. Must be "buy" or "sell".`);
    }

    // ── 1. Side ──────────────────────────────────────────────────────────
    let side: SwapSide = opts.side ? (String(opts.side).toLowerCase() as SwapSide) : opts.side;
    if (!side) {
      side = await select({
        message: 'Action:',
        choices: [
          { name: 'Buy  — spend USDC to buy token', value: 'buy' as SwapSide },
          { name: 'Sell — sell token for USDC', value: 'sell' as SwapSide },
        ],
      });
    }

    // ── 2. Token ───────────────────────────────────────────────────────────
    const tokenInput: string = opts.token ?? await input({
      message: 'Token (contract address or ticker):',
      validate: (v) => (v.length > 0 ? true : 'Please enter a token address or ticker'),
    });
    // ── 3. Chain (use explicit flag or derive from token) ────────────────
    let chain: Chain | undefined = opts.chain ? normalizeChain(opts.chain) : undefined;
    if (opts.chain && !chain) {
      warn(`Unsupported chain: ${opts.chain}`);
      return;
    }
    // With --chain, only candidates on that chain are offered
    const tokenInfo = await lookupToken(tokenInput, { chain });
    if (chain) {
      assertTokenOnChain(tokenInfo, chain);
    } else {
      chain = normalizeChain(tokenInfo.chain);
    }
    if (!chain) {
      warn('Unable to determine chain. Use --chain to specify.');
      return;
    }

    // ── 4. Amount ────────────────────────────────────────────────────────
    let maxBalance: number | undefined;
    if (side === 'sell') {
      const pnlRes = await get<Record<string, unknown>[]>('/users/pnls/all', { token: creds.accessToken });
      if (pnlRes.success && Array.isArray(pnlRes.data)) {
        const match = pnlRes.data.find((t) => {
          const addr = String(t.tokenAddress ?? '').toLowerCase();
          const cid = String(t.chainId ?? '').toLowerCase();
          const targetChain = chain.toLowerCase();
          return addr === tokenInfo.address.toLowerCase() && cid === targetChain;
        });
        if (match) {
          maxBalance = Number(match.balance ?? 0);
          info(`Available balance: ${chalk.bold(String(maxBalance))} ${tokenInfo.symbol ?? ''}`);
        }
      }
    }

    const amountLabel = side === 'buy' ? 'USD amount to spend' : `Token amount to sell${maxBalance ? ' ("all" for max)' : ''}`;
    let amount: string = opts.amount ?? await input({
      message: `${amountLabel}:`,
      validate: (v) => {
        if (side === 'sell' && v.toLowerCase() === 'all') return true;
        const n = parseFloat(v);
        return (isNaN(n) || n <= 0) ? 'Enter a valid positive number' : true;
      },
    });

    if (side === 'sell') {
      if (amount.toLowerCase() === 'all') {
        if (!maxBalance || maxBalance <= 0) {
          warn('Could not determine balance. Please enter an amount manually.');
          return;
        }
        amount = String(maxBalance);
        info(`Selling all: ${chalk.bold(amount)} ${tokenInfo.symbol ?? ''}`);
      } else if (maxBalance && parseFloat(amount) > maxBalance) {
        info(`Amount exceeds balance (${maxBalance}), using max balance`);
        amount = String(maxBalance);
      }
    }

    // ── 5. Dry run ───────────────────────────────────────────────────────
    if (opts.dryRun) {
      info('Simulating swap (dry-run)…');
      const spin = spinner('Simulating…');
      const simRes = await swapsSimulate(creds.accessToken, [{
        chain, side, tokenAddress: tokenInfo.address, buyUsdAmountOrSellTokenAmount: amount,
      }]);
      spin.stop();
      assertApiOk(simRes, 'Simulation failed');
      if (simRes.data && Array.isArray(simRes.data)) {
        for (const item of simRes.data) {
          printSwapSimulation(item);
        }
      }
      return;
    }

    // ── 6. Quote preview and limits ──────────────────────────────────────
    // Always fetched, also with -y: show expected output, fees, slippage and
    // price impact, and refuse quotes beyond the slippage / price-impact
    // limits. (With -y --json the quote is not printed, so stdout stays a
    // single JSON result, but the limits still apply.)
    const quoteSpin = spinner('Fetching quote…');
    let quote: CrossChainSwapsSimulateItem[] | undefined;
    try {
      const quoteRes = await swapsSimulate(creds.accessToken, [{
        chain, side, tokenAddress: tokenInfo.address, buyUsdAmountOrSellTokenAmount: amount,
      }]);
      if (quoteRes?.success && Array.isArray(quoteRes.data) && quoteRes.data.length > 0) quote = quoteRes.data;
    } catch {
      // handled below
    }
    quoteSpin.stop();

    if (quote) {
      if (!(opts.yes && isRawJson())) for (const item of quote) printSwapSimulation(item);
      const problem = quote.map((item) => quoteLimitError(item, limits)).find((e) => e !== null);
      if (problem) {
        if (problem.startsWith('the quote failed') && !opts.yes) {
          warn(`Not recommended: ${problem}.`);
        } else {
          throw new Error(`Swap not sent: ${problem}.`);
        }
      }
    } else if (opts.yes) {
      // Nobody reviews an unattended swap: never send one blind
      throw new Error('Swap not sent: could not fetch a quote. Run without -y to review and confirm it manually.');
    } else {
      warn('Could not fetch a quote — expected output, fees and slippage are unknown.');
    }

    // ── 7. Confirm & Touch ID ──────────────────────────────────────────
    if (!opts.yes) {
      await requireTransactionConfirmation(
        `${side.toUpperCase()} swap · ${amount} ${side === 'buy' ? 'USD' : 'tokens'} · ${chain}`,
        tokenInfo,
        { chain, side, amount: `${amount} ${side === 'buy' ? 'USD' : '(token)'}` },
      );
    }
    await requireTouchId();

    // ── 9. Execute ───────────────────────────────────────────────────────
    const spin = spinner('Executing swap…');
    const res = await swaps(creds.accessToken, [{
      chain, side, tokenAddress: tokenInfo.address, buyUsdAmountOrSellTokenAmount: amount,
    }]);
    spin.stop();

    assertApiOk(res, 'Swap failed');
    success('Swap submitted!');
    if (Array.isArray(res.data)) {
      for (const tx of res.data) printTxResult(tx);
    } else {
      printTxResult(res.data);
    }
  }));
