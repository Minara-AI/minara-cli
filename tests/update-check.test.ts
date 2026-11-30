/**
 * Tests that the update notice only ever prints a plain semver from the registry.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let tempDir: string;
vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof import('node:os')>('node:os');
  return { ...actual, homedir: () => tempDir };
});

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'minara-upd-'));
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(tempDir, { recursive: true, force: true });
});

function stubRegistry(version: unknown) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ version }) }));
}

describe('checkForUpdate', () => {
  it('returns a notice for a newer plain semver', async () => {
    stubRegistry('9.9.9');
    const { checkForUpdate } = await import('../src/update-check.js');
    expect(await checkForUpdate('0.4.7')).toContain('9.9.9');
  });

  it('ignores a registry version containing terminal control sequences', async () => {
    stubRegistry('9.9.9\u001b]52;c;ZXZpbA==\u0007');
    const { checkForUpdate } = await import('../src/update-check.js');
    expect(await checkForUpdate('0.4.7')).toBeNull();
  });
});
