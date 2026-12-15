import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

import { normalizeNoProxy } from '../plugins/huaweicloud-core/src/proxy/proxy-config.ts';
import { managedChildEnv } from '../plugins/huaweicloud-core/src/lib/jsonrpc-child.ts';

// #1256 D1: the environment every managed MCP child receives carries ONE
// normalized NO_PROXY spelling. The Supabase servers are Python/httpx
// processes that parse the variable themselves: a bracketed IPv6 entry
// (`[::1]`) arrives as host:port and mangles into `Invalid port ':1]'`
// (the reported execute_sql failure). The normalizer strips the brackets,
// keeps CIDR/domain forms untouched, accepts the comma and space separated
// spellings operators write, and de-duplicates.

test('normalizeNoProxy strips bracket IPv6 literals and keeps the port', () => {
  assert.equal(normalizeNoProxy('[::1]'), '::1');
  assert.equal(normalizeNoProxy('[::1]:8080'), '::1:8080');
  assert.equal(normalizeNoProxy('[2001:db8::1]'), '2001:db8::1');
  assert.equal(normalizeNoProxy('localhost,[::1]'), 'localhost,::1');
});

test('normalizeNoProxy keeps bare IPv6, IPv4, CIDR and domain forms untouched', () => {
  assert.equal(normalizeNoProxy('localhost,127.0.0.1,::1'), 'localhost,127.0.0.1,::1');
  assert.equal(normalizeNoProxy('10.0.0.0/8,.huawei.com'), '10.0.0.0/8,.huawei.com');
  assert.equal(normalizeNoProxy('*'), '*');
});

test('normalizeNoProxy accepts comma and space separators, dedupes, and drops empties', () => {
  assert.equal(normalizeNoProxy('localhost 127.0.0.1, ::1'), 'localhost,127.0.0.1,::1');
  assert.equal(normalizeNoProxy('[::1], ::1 , [::1]'), '::1');
  assert.equal(normalizeNoProxy(' , , '), '');
  assert.equal(normalizeNoProxy(''), '');
});

test('normalizeNoProxy drops malformed bracket entries rather than passing them through', () => {
  assert.equal(normalizeNoProxy('[::1'), '');
  assert.equal(normalizeNoProxy('[]'), '');
  assert.equal(normalizeNoProxy('[::1],localhost'), '::1,localhost');
});

test('managedChildEnv normalizes both NO_PROXY spellings and merges pack extras', () => {
  const env = managedChildEnv(
    { HUAWEICLOUD_ACCESS_KEY: 'ak' },
    { NO_PROXY: 'localhost,[::1]', no_proxy: '[::1]:8080', PATH: '/usr/bin' },
  );
  assert.equal(env.NO_PROXY, 'localhost,::1');
  assert.equal(env.no_proxy, '::1:8080');
  assert.equal(env.HUAWEICLOUD_ACCESS_KEY, 'ak');
  assert.equal(env.PATH, '/usr/bin');
});

test('managedChildEnv leaves an absent NO_PROXY absent', () => {
  const env = managedChildEnv({}, { PATH: '/usr/bin' });
  assert.equal(env.NO_PROXY, undefined);
  assert.equal(env.no_proxy, undefined);
});

test('a child spawned with managedChildEnv sees the normalized value', () => {
  const result = spawnSync(process.execPath, ['-e', 'process.stdout.write(process.env.NO_PROXY ?? "<unset>")'], {
    env: managedChildEnv({}, { ...process.env, NO_PROXY: 'localhost,127.0.0.1,::1,[::1]' }),
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, 'localhost,127.0.0.1,::1');
  assert.ok(!result.stdout.includes('['), 'no bracketed IPv6 entry reaches the child');
});
