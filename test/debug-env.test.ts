import assert from 'node:assert/strict';
import test from 'node:test';

import { DEVKIT_DEBUG_ENV, isDebugEnv } from '../plugins/huaweicloud-core/src/lib/debug-env.ts';

test('isDebugEnv accepts both documented spellings (#754)', () => {
  assert.equal(isDebugEnv('1'), true);
  assert.equal(isDebugEnv('true'), true);
});

test('isDebugEnv rejects unset, empty and other values (#754)', () => {
  for (const value of [undefined, '', '0', 'false', 'TRUE', 'True', 'yes', 'on', '2', ' true']) {
    assert.equal(isDebugEnv(value), false, `value=${String(value)}`);
  }
});

test('isDebugEnv(undefined) does not fall back to an ambient HUAWEICLOUD_DEVKIT_DEBUG (#754)', () => {
  const prev = process.env[DEVKIT_DEBUG_ENV];
  try {
    process.env[DEVKIT_DEBUG_ENV] = '1';
    assert.equal(isDebugEnv(undefined), false);
    assert.equal(isDebugEnv(), true);
  } finally {
    if (prev === undefined) delete process.env[DEVKIT_DEBUG_ENV];
    else process.env[DEVKIT_DEBUG_ENV] = prev;
  }
});

test('isDebugEnv reads HUAWEICLOUD_DEVKIT_DEBUG from process.env by default (#754)', () => {
  const prev = process.env[DEVKIT_DEBUG_ENV];
  try {
    process.env[DEVKIT_DEBUG_ENV] = '1';
    assert.equal(isDebugEnv(), true);
    process.env[DEVKIT_DEBUG_ENV] = 'true';
    assert.equal(isDebugEnv(), true);
    delete process.env[DEVKIT_DEBUG_ENV];
    assert.equal(isDebugEnv(), false);
  } finally {
    if (prev === undefined) delete process.env[DEVKIT_DEBUG_ENV];
    else process.env[DEVKIT_DEBUG_ENV] = prev;
  }
});
