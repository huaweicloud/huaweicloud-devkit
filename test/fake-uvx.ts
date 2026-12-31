// The shared fake-uvx seam for the harness env builders. The three env
// constructors (doctor-helpers, agent-install-harness, target-lifecycle)
// stage the same file: a fake uvx on PATH so resolveDependencyCommand's
// fallback tier resolves — without it a bare machine renders the managed
// child ids as "not found" plus the zero-Python bootstrap hint instead of
// the "running via uvx" line. Deliberately NOT a persistence fix: a
// fallback-tier resolution does not count as present (provision.ts only
// accepts env/candidate/path tiers), and PTY-driven installs stop the
// prompt-policy confirm through seedProvisionedBinaries' candidate seeds
// (~/.local/bin), not through this file. dash's `command -v` skips PATH
// entries without the exec bit, so the POSIX stub gets 0o755.
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function stageFakeUvx(home: string): string {
  const fakeBin = join(home, 'fake-bin');
  mkdirSync(fakeBin, { recursive: true });
  const uvx = join(fakeBin, process.platform === 'win32' ? 'uvx.exe' : 'uvx');
  if (!existsSync(uvx)) {
    writeFileSync(uvx, process.platform === 'win32' ? '@echo off\r\nexit /b 0\r\n' : '#!/bin/sh\nexit 0\n', 'utf8');
    if (process.platform !== 'win32') chmodSync(uvx, 0o755);
  }
  return fakeBin;
}
