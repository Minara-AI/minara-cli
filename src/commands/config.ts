import { Command } from 'commander';
import { input, select, confirm } from '@inquirer/prompts';
import chalk from 'chalk';
import { loadConfig, saveConfig, getMinaraDir, DEFAULT_BASE_URL } from '../config.js';
import { success, info, warn, wrapAction, sanitizeTerminal } from '../utils.js';
import { platform } from 'node:os';
import { isTouchIdAvailable, requireTouchId } from '../touchid.js';
import { isTrustedBaseUrl } from '../api/client.js';

/**
 * Turning off Touch ID or transaction confirmation lowers the protection on
 * fund operations, so it must be approved with Touch ID when Touch ID is
 * active on this Mac (M-250 / M-254 / M-278). On other platforms Touch ID
 * cannot run (fund operations already fail closed there), so the user must
 * still be able to switch it off.
 *
 * `requireTouchId()` exits the process if verification fails or is cancelled.
 */
async function approveLoweringProtection(touchIdEnabled: boolean | undefined): Promise<void> {
  if (!touchIdEnabled || platform() !== 'darwin') return;
  info('Touch ID is enabled — verify to change this protection.');
  await requireTouchId();
}

export const configCommand = new Command('config')
  .description('View or update CLI configuration')
  .action(wrapAction(async () => {
    const config = loadConfig();
    if (config.loadError) {
      warn(`Your config could not be read (${sanitizeTerminal(config.loadError)}).`);
      warn('Fund operations are blocked until it is fixed. Saving any setting below rewrites the file with defaults plus your change.');
    }

    const confirmTx = config.confirmBeforeTransaction !== false;
    const action = await select({
      message: 'Configuration:',
      choices: [
        { name: 'Show current config', value: 'show' },
        { name: 'Set base URL', value: 'baseUrl' },
        {
          name: `Touch ID  ${config.touchId ? chalk.green('[ON]') : chalk.dim('[OFF]')}`,
          value: 'touchId',
        },
        {
          name: `Transaction Confirmation  ${confirmTx ? chalk.green('[ON]') : chalk.dim('[OFF]')}`,
          value: 'confirmTx',
        },
        { name: 'Show config directory path', value: 'path' },
      ],
    });

    switch (action) {
      case 'show':
        console.log('');
        console.log(chalk.bold('Current Configuration:'));
        console.log(`  Base URL      : ${chalk.cyan(sanitizeTerminal(config.baseUrl))}${isTrustedBaseUrl(config.baseUrl) ? '' : chalk.red('  (untrusted — requests are blocked)')}`);
        console.log(`  Touch ID      : ${config.touchId ? chalk.green('Enabled') : chalk.dim('Disabled')}`);
        console.log(`  Confirm Tx    : ${confirmTx ? chalk.green('Enabled') : chalk.dim('Disabled')}`);
        console.log(`  Config Dir    : ${chalk.dim(getMinaraDir())}`);
        console.log('');
        break;

      case 'baseUrl': {
        const url = await input({
          message: 'Base URL:',
          default: isTrustedBaseUrl(config.baseUrl) ? config.baseUrl : DEFAULT_BASE_URL,
          validate: (v) => isTrustedBaseUrl(v)
            ? true
            : 'Base URL must be https://minara.ai or https://*.minara.ai (localhost needs MINARA_DEV=1 for development)',
        });
        saveConfig({ baseUrl: url });
        success(`Base URL set to ${url}`);
        break;
      }

      case 'touchId': {
        if (config.touchId) {
          // Currently enabled — offer to disable
          const disable = await confirm({
            message: 'Touch ID is currently enabled. Disable it?',
            default: false,
          });
          if (disable) {
            await approveLoweringProtection(config.touchId);
            saveConfig({ touchId: false });
            success('Touch ID protection disabled.');
          }
        } else {
          // Currently disabled — check availability then enable
          console.log('');
          info('Checking Touch ID availability…');

          if (!isTouchIdAvailable()) {
            console.log('');
            warn('Touch ID is not available on this device.');
            console.log(chalk.dim('  Make sure you are on a Mac with Touch ID and have enrolled at least one fingerprint.'));
            console.log('');
            break;
          }

          console.log(chalk.green('✔'), 'Touch ID hardware detected.');
          console.log('');
          console.log(chalk.dim('  When enabled, all fund-related operations (transfer, withdraw, swap, order, etc.)'));
          console.log(chalk.dim('  will require Touch ID verification before execution.'));
          console.log('');

          const enable = await confirm({
            message: 'Enable Touch ID protection?',
            default: true,
          });
          if (enable) {
            saveConfig({ touchId: true });
            success('Touch ID protection enabled!');
            console.log(chalk.dim('  All fund-related operations now require fingerprint verification.'));
          }
        }
        break;
      }

      case 'confirmTx': {
        if (confirmTx) {
          const disable = await confirm({
            message: 'Transaction confirmation is currently enabled. Disable it?',
            default: false,
          });
          if (disable) {
            await approveLoweringProtection(config.touchId);
            saveConfig({ confirmBeforeTransaction: false });
            success('Transaction confirmation disabled.');
            warn('Fund-related operations will no longer require a second confirmation.');
          }
        } else {
          const enable = await confirm({
            message: 'Enable transaction confirmation for fund-related operations?',
            default: true,
          });
          if (enable) {
            saveConfig({ confirmBeforeTransaction: true });
            success('Transaction confirmation enabled!');
            console.log(chalk.dim('  All fund-related operations now require a second confirmation before execution.'));
          }
        }
        break;
      }

      case 'path':
        info(`Config directory: ${getMinaraDir()}`);
        break;
    }
  }));
