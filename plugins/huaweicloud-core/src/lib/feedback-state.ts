import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { devkitStateBase } from './state-dir.ts';

// The feedback install ID is deliberately separate from the telemetry install
// ID: it identifies one feedback installation for hdkitservice rate limiting
// only, carries no account or telemetry meaning, and lives in the writable
// devkit state tree (the same tree the approval tokens use).
const INSTALL_ID_PATTERN = /^[a-f0-9]{32}$/;

export function feedbackStateDir(): string {
  return join(devkitStateBase(), 'feedback');
}

export function feedbackInstallIdPath(): string {
  return join(feedbackStateDir(), 'install-id');
}

function ensureStateDir(): void {
  const dir = feedbackStateDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Windows may not support POSIX modes; the directory is per-user.
  }
}

function writePrivateFile(path: string, content: string): void {
  writeFileSync(path, content, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    // Windows may not support POSIX modes; the directory is per-user.
  }
}

export function generateOrRecoverFeedbackInstallId(): string {
  const path = feedbackInstallIdPath();
  try {
    const existing = readFileSync(path, 'utf8').trim();
    if (INSTALL_ID_PATTERN.test(existing)) return existing;
  } catch {
    // First use, or an unreadable/corrupt file: regenerate below.
  }

  ensureStateDir();
  const installId = randomBytes(16).toString('hex');
  writePrivateFile(path, installId);
  return installId;
}
