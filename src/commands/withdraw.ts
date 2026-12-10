import { Command } from 'commander';
import { input } from '@inquirer/prompts';
import chalk from 'chalk';
import { transfer, getAssets } from '../api/crosschain.js';
import { requireAuth } from '../config.js';
import { success, spinner, assertApiOk, selectChain, wrapAction, requireTransactionConfirmation, lookupToken, validateAddress, parseChainOption, assertTokenOnChain, sanitizeTerminal, recipientAddressWarning, warn, cleanTokenText, TOKEN_SYMBOL_MAX } from '../utils.js';
import type { Chain } from '../types.js';
import { requireTouchId } from '../touchid.js';
import { printTxResult } from '../formatters.js';

export const withdrawCommand = new Command('withdraw')
  .description('Withdraw tokens from your Minara wallet to an external address')
  .option('-c, --chain <chain>', 'Blockchain network')
  .option('-t, --token <address|ticker>', 'Token contract address or ticker symbol')
  .option('-a, --amount <amount>', 'Amount to withdraw')
  .option('--to <address>', 'Destination address')
  .option('-y, --yes', 'Skip confirmation')
  .action(wrapAction(async (opts) => {
    const creds = requireAuth();

    // ── 0. Validate CLI options early ────────────────────────────────────
    if (opts.amount) {
      const amountNum = parseFloat(opts.amount);
      if (isNaN(amountNum) || amountNum <= 0) {
        throw new Error('Amount must be a positive number');
      }
    }
    const chainOpt: Chain | undefined = opts.chain ? parseChainOption(opts.chain) : undefined;
    if (opts.to) {
      if (!chainOpt) {
        throw new Error('--chain is required when --to is provided');
      }
      const addrValidation = validateAddress(opts.to, chainOpt);
      if (addrValidation !== true) {
        throw new Error(addrValidation);
      }
    }

    // ── 1. Show current assets for reference (only in interactive mode)
    if (!opts.chain && !opts.token && !opts.amount && !opts.to) {
      const assetsSpin = spinner('Fetching your assets…');
      const assetsRes = await getAssets(creds.accessToken);
      assetsSpin.stop();

      if (assetsRes.success && assetsRes.data) {
        const assets = assetsRes.data;
        if (Array.isArray(assets) && assets.length > 0) {
          console.log('');
          console.log(chalk.dim('Your current assets:'));
          for (const asset of assets.slice(0, 15)) {
            const sym = cleanTokenText(asset.symbol ?? asset.tokenSymbol ?? '', TOKEN_SYMBOL_MAX);
            const bal = cleanTokenText(asset.balance ?? asset.amount ?? '', 40);
            const ch = cleanTokenText(asset.chain ?? asset.chainName ?? '', 32);
            if (sym || bal) {
              console.log(chalk.dim(`  ${sym}  ${bal}  (${ch})`));
            }
          }
          if (assets.length > 15) {
            console.log(chalk.dim(`  … and ${assets.length - 15} more`));
          }
          console.log('');
        }
      }
    }

    // ── 2. Chain ─────────────────────────────────────────────────────────
    const chain: Chain = chainOpt ?? await selectChain('Withdraw on which blockchain?');

    // ── 3. Token ─────────────────────────────────────────────────────────
    const tokenInput: string = opts.token ?? await input({
      message: `Token on ${chalk.cyan(chain)} (address or ticker, native = ${'0x' + '0'.repeat(40)}):`,
      validate: (v) => (v.length > 0 ? true : 'Token is required'),
    });
    const tokenInfo = await lookupToken(tokenInput, { chain });
    assertTokenOnChain(tokenInfo, chain);

    // ── 4. Amount ────────────────────────────────────────────────────────
    const amount: string = opts.amount ?? await input({
      message: 'Amount to withdraw:',
      validate: (v) => {
        const n = parseFloat(v);
        return (isNaN(n) || n <= 0) ? 'Enter a valid positive number' : true;
      },
    });

    // ── 5. Destination ───────────────────────────────────────────────────
    const recipient: string = (opts.to ?? await input({
      message: 'Destination address (your external wallet):',
      validate: (v) => validateAddress(v, chain),
    })).trim();
    const recipientWarning = recipientAddressWarning(recipient, chain);
    if (recipientWarning) warn(recipientWarning);

    // ── 6. Confirm & Touch ID ──────────────────────────────────────────
    if (!opts.yes) {
      await requireTransactionConfirmation(
        `Withdraw ${amount} → ${recipient} · ${chain}`,
        tokenInfo,
        { chain, amount, destination: recipient },
      );
    }
    await requireTouchId();

    // ── 8. Execute ───────────────────────────────────────────────────────
    const spin = spinner('Processing withdrawal…');
    const res = await transfer(creds.accessToken, { chain, tokenAddress: tokenInfo.address, tokenAmount: amount, recipient });
    spin.stop();

    assertApiOk(res, 'Withdrawal failed');

    success('Withdrawal submitted!');
    printTxResult(res.data);
    console.log(chalk.dim('\nIt may take a few minutes for the transaction to be confirmed on-chain.'));
  }));
