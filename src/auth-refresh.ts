/**
 * Session refresh module.
 *
 * When the API returns 401, this module provides an interactive re-login
 * flow so the user doesn't have to manually run `minara login` again.
 *
 * Imported DYNAMICALLY by api/client.ts to avoid circular dependencies:
 *   client.ts → (dynamic) auth-refresh.ts → api/auth.ts → client.ts
 */

import { confirm, input } from '@inquirer/prompts';
import chalk from 'chalk';
import { loadCredentials, saveCredentials } from './config.js';
import { sendEmailCode, verifyEmailCode } from './api/auth.js';
import type { SessionIdentity } from './session.js';

/** What happened after a 401, and whether the original request may be sent again. */
export type ReAuthOutcome =
  /** Same account confirmed and the request is a read: replay it with this token. */
  | { kind: 'retry'; token: string }
  /**
   * Signed in again (credentials saved) but the request must NOT be replayed.
   * `token` is set only when the new session is the same account.
   */
  | { kind: 'renewed'; message: string; token?: string }
  /** Declined, cancelled or failed: nothing changed. */
  | { kind: 'failed' };

/**
 * Whether the new session provably belongs to the account of the expired one.
 * Fails closed: compares user IDs when both are known, otherwise the emails
 * the server returned; with nothing to compare, the answer is "no" (M-366).
 */
function provablySameAccount(
  old: { userId?: string; email?: string } | null | undefined,
  next: { id?: string; email?: string },
): boolean {
  if (old?.userId && next.id) return String(old.userId) === String(next.id);
  if (old?.email && next.email) return old.email.toLowerCase() === next.email.toLowerCase();
  return false;
}

/** The identities are known on both sides and differ. */
function provablyDifferentAccount(
  old: { userId?: string; email?: string } | null | undefined,
  next: { id?: string; email?: string },
): boolean {
  if (old?.userId && next.id && String(old.userId) !== String(next.id)) return true;
  return !!old?.email && !!next.email && old.email.toLowerCase() !== next.email.toLowerCase();
}

/**
 * Attempt to re-authenticate interactively after a 401.
 *
 * The original request was rejected by the server, so nothing was executed.
 * It is only sent again automatically when it is a read (`replayable`) and the
 * new session provably belongs to the same account. A write — a swap,
 * transfer, order, cancellation, account change — is never replayed: the
 * user re-runs the command and goes through its confirmation again with
 * current quotes and prices (M-366).
 */
export async function attemptReAuth(
  opts: { replayable?: boolean; expected?: SessionIdentity } = {},
): Promise<ReAuthOutcome> {
  try {
    console.log('');
    console.log(
      chalk.yellow('⚠'),
      chalk.yellow('Your session has expired or is invalid.'),
    );

    // ── Ask user whether to re-login ──────────────────────────────────
    const wantReLogin = await confirm({
      message: 'Would you like to re-login now?',
      default: true,
    });

    if (!wantReLogin) {
      console.log(chalk.dim('Run `minara login` to manually refresh your session.'));
      return { kind: 'failed' };
    }
    // ── Determine email ─────────────────────────────────────────────────
    // The account to compare with is the one the expiring token belonged to
    // when this command loaded it. The credentials file may have been switched
    // to another account since (e.g. a login in another terminal), so it is
    // only used to pre-fill the email (M-432).
    const creds = loadCredentials();
    const expected = opts.expected;
    let email = expected?.email ?? creds?.email;

    if (!email) {
      email = await input({
        message: 'Email address:',
        validate: (v) => (v.includes('@') ? true : 'Enter a valid email'),
      });
    } else {
      console.log(chalk.dim(`Sending verification code to ${email}…`));
    }

    // ── Send code ───────────────────────────────────────────────────────
    const codeRes = await sendEmailCode({ email, platform: 'web' });

    if (!codeRes.success) {
      console.error(
        chalk.red('✖'),
        `Failed to send code: ${codeRes.error?.message ?? 'Unknown error'}`,
      );
      return { kind: 'failed' };
    }

    console.log(chalk.green('✔'), `Verification code sent to ${chalk.cyan(email)}`);

    // ── Get code from user ──────────────────────────────────────────────
    const code = await input({
      message: 'Enter verification code:',
      validate: (v) => (v.length > 0 ? true : 'Code is required'),
    });

    // ── Verify ──────────────────────────────────────────────────────────
    const verifyRes = await verifyEmailCode({
      email,
      code,
      channel: 'web',
      deviceType: 'desktop',
    });

    if (!verifyRes.success || !verifyRes.data) {
      console.error(
        chalk.red('✖'),
        `Verification failed: ${verifyRes.error?.message ?? 'Invalid code'}`,
      );
      return { kind: 'failed' };
    }

    const user = verifyRes.data;
    const newToken = user.access_token;

    if (!newToken) {
      console.error(chalk.red('✖'), 'No access token in response.');
      return { kind: 'failed' };
    }

    const newEmail = user.email ?? email;

    // ── Save new credentials ────────────────────────────────────────────
    saveCredentials({
      accessToken: newToken,
      userId: user.id,
      email: newEmail,
      displayName: user.displayName,
    });

    // ── Decide whether the original request may be sent again ───────────
    // Only the server's answer counts as the new identity, not the email
    // typed or remembered locally.
    const next = { id: user.id, email: user.email };
    if (provablyDifferentAccount(expected, next)) {
      const message = `Signed in as a different account (${newEmail}). The pending request was NOT retried. `
        + 'Run the command again if you want to perform it with this account.';
      console.log(chalk.yellow('⚠'), chalk.yellow(message));
      console.log('');
      return { kind: 'renewed', message };
    }
    if (!provablySameAccount(expected, next)) {
      const message = 'Signed in again, but the new session could not be matched to the expired one, '
        + 'so the pending request was NOT retried. Run the command again.';
      console.log(chalk.yellow('⚠'), chalk.yellow(message));
      console.log('');
      return { kind: 'renewed', message };
    }
    if (!opts.replayable) {
      const message = 'Signed in again. The pending request changes your account (e.g. a trade, transfer or order), '
        + 'so it was NOT sent automatically. Run the command again to review and confirm it with current prices.';
      console.log(chalk.green('✔'), message);
      console.log('');
      return { kind: 'renewed', message, token: newToken };
    }

    console.log(chalk.green('✔'), 'Re-login successful! Retrying your request…');
    console.log('');

    return { kind: 'retry', token: newToken };
  } catch (err) {
    // Handle Ctrl+C or closed prompt
    if (err instanceof Error && (err.message.includes('closed') || err.message.includes('aborted'))) {
      console.log(chalk.dim('\nRe-login cancelled.'));
    } else {
      console.error(
        chalk.red('✖'),
        `Re-login error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return { kind: 'failed' };
  }
}
