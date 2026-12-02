import { Command } from 'commander';
import { confirm } from '@inquirer/prompts';
import { logout as logoutApi } from '../api/auth.js';
import { loadCredentials, clearCredentials } from '../config.js';
import { success, warn, spinner, wrapAction, sanitizeTerminal } from '../utils.js';

export const logoutCommand = new Command('logout')
  .description('Logout from your Minara account')
  .option('-y, --yes', 'Skip confirmation')
  .option('--local', 'Only remove local credentials, even if the server session cannot be revoked')
  .action(wrapAction(async (opts: { yes?: boolean; local?: boolean }) => {
    const creds = loadCredentials();
    if (!creds?.accessToken) {
      warn('You are not logged in.');
      return;
    }

    if (!opts.yes) {
      const confirmed = await confirm({
        message: 'Are you sure you want to logout?',
        default: false,
      });
      if (!confirmed) return;
    }

    const spin = spinner('Logging out…');
    let failure: string | undefined;
    try {
      const res = await logoutApi(creds.accessToken);
      if (!res.success && res.error?.code !== 401) {
        // 401 means the session is already invalid on the server: nothing to revoke
        failure = sanitizeTerminal(res.error?.message ?? 'unknown error');
      }
    } catch (err) {
      failure = sanitizeTerminal(err instanceof Error ? err.message : String(err));
    }
    spin.stop();

    if (failure && !opts.local) {
      // Keep the token so the user can retry: once it is deleted locally the
      // server session can no longer be revoked from this machine.
      throw new Error(
        `Could not revoke your session on the server (${failure}). `
        + 'Your local credentials were kept so you can retry `minara logout`. '
        + 'To remove them anyway, run `minara logout --local`.',
      );
    }

    clearCredentials();
    if (failure) {
      warn(`The server session could not be revoked (${failure}); it stays valid until it expires.`);
      success('Local credentials cleared.');
    } else {
      success('Logged out: server session revoked and local credentials cleared.');
    }
  }));
