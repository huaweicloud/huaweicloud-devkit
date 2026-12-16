import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  diagnoseSupabaseDataConfig,
  diagnoseSupabaseMgrConfig,
  supabaseDataBindingsFile,
  supabaseMgrRequestsFile,
} from '../plugins/huaweicloud-core/src/lib/supabase-config-diagnostics.ts';
import { fixtureDir } from './fixture-dir.ts';

// #1256 D2: the read-only Supabase configuration diagnosis. The report's
// issue #4 was an agent probing HUAWEICLOUD_MCP_RDS_SUPABASE_MGR_REQUESTS_FILE
// with printenv, not seeing the sidecar-injected default, and concluding
// "not configured". The diagnosis must answer readiness from the effective
// path alone — including "missing" and "present but unusable" — without
// exposing secret values.

function homeEnv(): NodeJS.ProcessEnv {
  return { HUAWEICLOUD_HOME: fixtureDir('issue-1256-config-home-') };
}

function configDir(env: NodeJS.ProcessEnv): string {
  const dir = join(env.HUAWEICLOUD_HOME!, '.config', 'huaweicloud');
  mkdirSync(dir, { recursive: true });
  return dir;
}

test('mgr requests path follows the env override, else the config-tree default', () => {
  const env = homeEnv();
  assert.equal(supabaseMgrRequestsFile(env).source, 'default');
  assert.match(supabaseMgrRequestsFile(env).path, /supabase-requests\.json$/);
  const overridden = { ...env, HUAWEICLOUD_MCP_RDS_SUPABASE_MGR_REQUESTS_FILE: '/tmp/custom-requests.json' };
  assert.deepEqual(supabaseMgrRequestsFile(overridden), { path: '/tmp/custom-requests.json', source: 'env' });
});

test('mgr diagnosis reports a missing registry as not ready with the concrete path', () => {
  const diagnosis = diagnoseSupabaseMgrConfig(homeEnv());
  assert.equal(diagnosis.ready, false);
  assert.equal(diagnosis.requestsRegistry.exists, false);
  assert.match(diagnosis.requestsRegistry.path, /supabase-requests\.json$/);
  assert.match(diagnosis.hint, /do NOT probe them with printenv/);
  assert.equal(diagnosis.plans.path, null);
  assert.equal(diagnosis.plans.owner, 'supabase-mgr MCP server');
});

test('mgr diagnosis reports a ready 0600 registry with alias names only', () => {
  const env = homeEnv();
  configDir(env);
  const path = supabaseMgrRequestsFile(env).path;
  writeFileSync(path, JSON.stringify({ create_app: { password: 's3cret-value' } }), { mode: 0o600 });
  chmodSync(path, 0o600);
  const diagnosis = diagnoseSupabaseMgrConfig(env);
  assert.equal(diagnosis.ready, true);
  assert.deepEqual(diagnosis.requestsRegistry.names, ['create_app']);
  assert.equal(JSON.stringify(diagnosis).includes('s3cret-value'), false, 'no secret value crosses the diagnosis');
});

test('mgr diagnosis catches invalid JSON and loose permissions without reading values', () => {
  const badJsonEnv = homeEnv();
  configDir(badJsonEnv);
  const badPath = supabaseMgrRequestsFile(badJsonEnv).path;
  writeFileSync(badPath, '{ not json', { mode: 0o600 });
  const badJson = diagnoseSupabaseMgrConfig(badJsonEnv);
  assert.equal(badJson.ready, false);
  assert.ok(badJson.requestsRegistry.issues.some((issue) => /not valid JSON/.test(issue)));

  const looseEnv = homeEnv();
  configDir(looseEnv);
  const loosePath = supabaseMgrRequestsFile(looseEnv).path;
  writeFileSync(loosePath, '{}', { mode: 0o644 });
  chmodSync(loosePath, 0o644);
  const loose = diagnoseSupabaseMgrConfig(looseEnv);
  if (process.platform === 'win32') {
    // Windows does not model POSIX permission bits; the diagnosis skips the
    // 0600 requirement there, so a readable file is reported ready.
    assert.equal(loose.ready, true);
    assert.equal(
      loose.requestsRegistry.issues.some((issue) => /0600/.test(issue)),
      false,
    );
  } else {
    assert.equal(loose.ready, false);
    assert.ok(loose.requestsRegistry.issues.some((issue) => /0600/.test(issue)));
  }
});

test(
  'mgr diagnosis refuses symbolic links',
  { skip: process.platform === 'win32' ? 'creating file symlinks needs Windows developer mode' : false },
  () => {
    const linkEnv = homeEnv();
    configDir(linkEnv);
    const realPath = join(linkEnv.HUAWEICLOUD_HOME!, 'real.json');
    writeFileSync(realPath, '{}', { mode: 0o600 });
    symlinkSync(realPath, supabaseMgrRequestsFile(linkEnv).path);
    const link = diagnoseSupabaseMgrConfig(linkEnv);
    assert.equal(link.ready, false);
    assert.ok(link.requestsRegistry.issues.some((issue) => /symbolic link/.test(issue)));
  },
);

test('mgr diagnosis refuses oversized files', () => {
  const bigEnv = homeEnv();
  configDir(bigEnv);
  const bigPath = supabaseMgrRequestsFile(bigEnv).path;
  writeFileSync(bigPath, JSON.stringify({ a: 'x'.repeat(70 * 1024) }), { mode: 0o600 });
  chmodSync(bigPath, 0o600);
  const big = diagnoseSupabaseMgrConfig(bigEnv);
  assert.equal(big.ready, false);
  assert.ok(big.requestsRegistry.issues.some((issue) => /byte limit/.test(issue)));
});

test('data diagnosis reports bindings profiles and validity', () => {
  const env = homeEnv();
  assert.equal(supabaseDataBindingsFile(env).source, 'default');
  const missing = diagnoseSupabaseDataConfig(env);
  assert.equal(missing.ready, false);
  assert.match(missing.hint, /do NOT probe them with printenv/);

  configDir(env);
  const path = supabaseDataBindingsFile(env).path;
  writeFileSync(
    path,
    JSON.stringify({
      default: 'app1',
      profiles: {
        app1: { url: 'https://1.2.3.4:8443', anon_key_file: '/tmp/anon', service_role_key_file: '/tmp/srk' },
      },
    }),
    { mode: 0o600 },
  );
  chmodSync(path, 0o600);
  const ready = diagnoseSupabaseDataConfig(env);
  assert.equal(ready.ready, true);
  assert.deepEqual(ready.bindings.names, ['default', 'profiles']);
});
