/**
 * Per-process session bookkeeping for the re-login flow (M-366, M-432).
 *
 * Dependency-free so the API client, config and utils can all use it without
 * import cycles.
 *
 * - The identity a token belonged to when the command loaded it. After a
 *   re-login the new session is compared with this identity, not with whatever
 *   the credentials file holds at that moment (another terminal may have
 *   signed in to a different account in the meantime).
 * - Whether the user has confirmed a transaction since the last re-login. A
 *   command that signed in again mid-way sends no further writes until the
 *   user confirms again, so a batch (e.g. `perps close --all`) does not keep
 *   going with prices, quotes or a confirmation from before the re-login.
 */

export interface SessionIdentity {
  userId?: string;
  email?: string;
}

const identities = new Map<string, SessionIdentity>();
let seq = 0;
let reloginSeq = 0;
let confirmSeq = 0;

/** Record which account a token belongs to, when the command loads it. */
export function rememberSessionIdentity(token: string | undefined, identity: SessionIdentity): void {
  if (!token) return;
  if (!identity.userId && !identity.email) return;
  identities.set(token, { userId: identity.userId, email: identity.email });
}

/** The account a token was loaded for, if known. */
export function sessionIdentity(token: string | undefined): SessionIdentity | undefined {
  return token ? identities.get(token) : undefined;
}

/** A re-login changed the stored credentials in this process. */
export function noteRelogin(): void {
  reloginSeq = ++seq;
}

/** The user confirmed a transaction (after any re-login so far). */
export function noteTransactionConfirmed(): void {
  confirmSeq = ++seq;
}

/**
 * True when this process signed in again and the user has not confirmed a
 * transaction since. Writes must not be sent until they do.
 */
export function writesBlockedByRelogin(): boolean {
  return reloginSeq > 0 && confirmSeq < reloginSeq;
}

export const WRITES_BLOCKED_AFTER_RELOGIN_MESSAGE =
  'You signed in again during this command, so it sends no further changes (trades, transfers, orders, settings) '
  + 'based on prices, quotes or a confirmation from before the re-login. Run the command again to review and confirm it.';

/** Test helper: forget everything. */
export function _resetSessionForTests(): void {
  identities.clear();
  seq = 0;
  reloginSeq = 0;
  confirmSeq = 0;
}
