import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { fixtureDir } from './fixture-dir.ts';
import { deployNginx, type DeployNginxExec } from '../plugins/huaweicloud-core/src/sandbox/deploy-nginx.ts';
import {
  buildNginxConfRemoveScript,
  buildNginxConfScanScript,
  buildNginxManagedMarker,
  NGINX_CONF_DIR,
  NGINX_MANAGED_MARKER_PREFIX,
  NGINX_STALE_CONF_MAX_AGE_MS,
  parseNginxConfScanOutput,
  parseNginxManagedMarker,
  selectStaleNginxConfigs,
} from '../plugins/huaweicloud-core/src/sandbox/deploy-nginx-verify.ts';

const NOW = new Date('2026-12-31T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;

function marker(project: string, config: string, writtenAt: Date): string {
  return buildNginxManagedMarker(project, config, writtenAt);
}

test('buildNginxManagedMarker emits the exact structured marker prefix (#951)', () => {
  const line = marker('myapp', 'site', NOW);
  assert.equal(line, `${NGINX_MANAGED_MARKER_PREFIX} project=myapp config=site written-at=2026-12-31T12:00:00.000Z`);
  assert.match(line, /^# managed-by: huaweicloud-devkit deploy_nginx /);
});

test('parseNginxManagedMarker round-trips and requires the full anchored marker line (#951)', () => {
  const parsed = parseNginxManagedMarker(marker('myapp', 'site', NOW));
  assert.ok(parsed);
  assert.equal(parsed.project, 'myapp');
  assert.equal(parsed.config, 'site');
  assert.equal(parsed.writtenAt, '2026-12-31T12:00:00.000Z');
  assert.equal(parsed.writtenAtMs, NOW.getTime());

  // Marker may be followed by config body lines; only the first line is read.
  assert.equal(parseNginxManagedMarker(`${marker('myapp', 'site', NOW)}\nserver { listen 8080; }`)?.project, 'myapp');

  // Malformed / absent / foreign markers never parse.
  assert.equal(parseNginxManagedMarker(undefined), undefined);
  assert.equal(parseNginxManagedMarker(''), undefined);
  assert.equal(parseNginxManagedMarker(`server { listen 8080; }`), undefined);
  assert.equal(parseNginxManagedMarker(`${NGINX_MANAGED_MARKER_PREFIX} project=myapp config=site`), undefined);
  assert.equal(
    parseNginxManagedMarker(`${NGINX_MANAGED_MARKER_PREFIX} project=myapp config=site written-at=not-a-date`),
    undefined,
  );
  assert.equal(
    parseNginxManagedMarker(`${NGINX_MANAGED_MARKER_PREFIX} project=myapp config=site written-at=2026-12-31`),
    undefined,
  );
  assert.equal(
    parseNginxManagedMarker(
      `${NGINX_MANAGED_MARKER_PREFIX} project=myapp config=site written-at=2026-12-31T12:00:00.000Z extra`,
    ),
    undefined,
  );
  assert.equal(parseNginxManagedMarker(`prefix ${marker('myapp', 'site', NOW)}`), undefined);
});

test('parseNginxManagedMarker survives percent-encoded project/config tokens (#951)', () => {
  const line = marker('my app', 'site name', NOW);
  const parsed = parseNginxManagedMarker(line);
  assert.ok(parsed);
  assert.equal(parsed.project, 'my app');
  assert.equal(parsed.config, 'site name');
});

test('selectStaleNginxConfigs removes same-project old configs but not the target path (#951)', () => {
  const selected = selectStaleNginxConfigs(
    [
      {
        path: `${NGINX_CONF_DIR}/myapp-old.conf`,
        kind: 'file',
        header: marker('myapp', 'myapp-old', new Date(NOW.getTime() - HOUR)),
      },
      {
        path: `${NGINX_CONF_DIR}/myapp.conf`,
        kind: 'file',
        header: marker('myapp', 'myapp', new Date(NOW.getTime() - HOUR)),
      },
    ],
    { targetPath: `${NGINX_CONF_DIR}/myapp.conf`, project: 'myapp', now: NOW },
  );
  assert.deepEqual(
    selected.map((c) => c.path),
    [`${NGINX_CONF_DIR}/myapp-old.conf`],
  );
});

test('selectStaleNginxConfigs keeps other projects fresh configs and removes expired ones (#951)', () => {
  const fresh = marker('other', 'other-app', new Date(NOW.getTime() - 2 * HOUR));
  const expired = marker('other', 'other-app', new Date(NOW.getTime() - 25 * HOUR));
  const selected = selectStaleNginxConfigs(
    [
      { path: `${NGINX_CONF_DIR}/fresh.conf`, kind: 'file', header: fresh },
      { path: `${NGINX_CONF_DIR}/expired.conf`, kind: 'file', header: expired },
    ],
    { targetPath: `${NGINX_CONF_DIR}/myapp.conf`, project: 'myapp', now: NOW },
  );
  assert.deepEqual(
    selected.map((c) => c.path),
    [`${NGINX_CONF_DIR}/expired.conf`],
  );
});

test('selectStaleNginxConfigs uses a strict expiry boundary and default 24h threshold (#951)', () => {
  assert.equal(NGINX_STALE_CONF_MAX_AGE_MS, 24 * HOUR);
  const exact = marker('other', 'app', new Date(NOW.getTime() - NGINX_STALE_CONF_MAX_AGE_MS));
  const over = marker('other', 'app', new Date(NOW.getTime() - NGINX_STALE_CONF_MAX_AGE_MS - 1));
  const future = marker('other', 'app', new Date(NOW.getTime() + HOUR));
  const selected = selectStaleNginxConfigs(
    [
      { path: `${NGINX_CONF_DIR}/exact.conf`, kind: 'file', header: exact },
      { path: `${NGINX_CONF_DIR}/over.conf`, kind: 'file', header: over },
      { path: `${NGINX_CONF_DIR}/future.conf`, kind: 'file', header: future },
    ],
    { targetPath: `${NGINX_CONF_DIR}/myapp.conf`, project: 'myapp', now: NOW },
  );
  assert.deepEqual(
    selected.map((c) => c.path),
    [`${NGINX_CONF_DIR}/over.conf`],
  );

  // maxAgeMs is injectable for tests.
  const custom = selectStaleNginxConfigs(
    [{ path: `${NGINX_CONF_DIR}/a.conf`, kind: 'file', header: marker('other', 'a', NOW) }],
    {
      targetPath: `${NGINX_CONF_DIR}/myapp.conf`,
      project: 'myapp',
      now: new Date(NOW.getTime() + 2 * HOUR),
      maxAgeMs: HOUR,
    },
  );
  assert.deepEqual(
    custom.map((c) => c.path),
    [`${NGINX_CONF_DIR}/a.conf`],
  );
});

test('selectStaleNginxConfigs never selects unmarked, malformed, non-regular, or out-of-dir entries (#951)', () => {
  const old = new Date(NOW.getTime() - 48 * HOUR);
  const selected = selectStaleNginxConfigs(
    [
      { path: `${NGINX_CONF_DIR}/user.conf`, kind: 'file', header: 'server { listen 8080; }' },
      {
        path: `${NGINX_CONF_DIR}/user-marker-prefix.conf`,
        kind: 'file',
        header: `${NGINX_MANAGED_MARKER_PREFIX} broken`,
      },
      { path: `${NGINX_CONF_DIR}/symlink.conf`, kind: 'symlink', header: marker('myapp', 'symlink', old) },
      { path: `${NGINX_CONF_DIR}/dir.conf`, kind: 'directory', header: marker('myapp', 'dir', old) },
      { path: `${NGINX_CONF_DIR}/other.conf`, kind: 'other', header: marker('myapp', 'other', old) },
      { path: `/etc/nginx/other/myapp.conf`, kind: 'file', header: marker('myapp', 'myapp', old) },
      { path: `${NGINX_CONF_DIR}/nested/myapp.conf`, kind: 'file', header: marker('myapp', 'myapp', old) },
      { path: `${NGINX_CONF_DIR}/star*.conf`, kind: 'file', header: marker('myapp', 'star', old) },
      { path: `${NGINX_CONF_DIR}/notconf.txt`, kind: 'file', header: marker('myapp', 'notconf', old) },
    ],
    { targetPath: `${NGINX_CONF_DIR}/myapp.conf`, project: 'myapp', now: NOW },
  );
  assert.deepEqual(selected, []);
});

test('buildNginxConfRemoveScript refuses unsafe paths and never emits a wildcard (#951)', () => {
  assert.throws(
    () => buildNginxConfRemoveScript([`${NGINX_CONF_DIR}/../evil.conf`], { sudo: false }),
    /unsafe nginx config path/,
  );
  assert.throws(
    () => buildNginxConfRemoveScript([`${NGINX_CONF_DIR}/*.conf`], { sudo: false }),
    /unsafe nginx config path/,
  );
  assert.throws(() => buildNginxConfRemoveScript(['/tmp/other.conf'], { sudo: false }), /unsafe nginx config path/);
  assert.equal(buildNginxConfRemoveScript([], { sudo: false }), '');

  const script = buildNginxConfRemoveScript([`${NGINX_CONF_DIR}/a b.conf`, `${NGINX_CONF_DIR}/it's.conf`], {
    sudo: false,
  });
  assert.match(script, /^rm -- '\/etc\/nginx\/conf\.d\/a b\.conf' '\/etc\/nginx\/conf\.d\/it'"'"'s\.conf'$/m);
  assert.doesNotMatch(script, /rm\s+[^\n]*\*/, 'removal must never use a shell wildcard');
});

test(
  'scan → parse → select → remove works end-to-end on a real conf dir fixture (#951)',
  { skip: process.platform === 'win32' },
  () => {
    const confDir = fixtureDir('nginx-conf');
    const target = join(confDir, 'myapp.conf');
    const oldSameProject = join(confDir, 'myapp-old.conf');
    const expiredOther = join(confDir, 'other-expired.conf');
    const freshOther = join(confDir, 'other-fresh.conf');
    const userOwned = join(confDir, 'user-owned.conf');
    const malformed = join(confDir, 'malformed.conf');
    const dirEntry = join(confDir, 'dir.conf');
    const outsideDir = fixtureDir('nginx-outside');
    const outsideTarget = join(outsideDir, 'outside.conf');
    const symlinkEntry = join(confDir, 'link.conf');

    writeFileSync(
      target,
      `${marker('myapp', 'myapp', new Date(NOW.getTime() - 30 * HOUR))}\nserver { listen 8080; }\n`,
    );
    writeFileSync(oldSameProject, `${marker('myapp', 'myapp-old', new Date(NOW.getTime() - 2 * HOUR))}\nserver {}\n`);
    writeFileSync(
      expiredOther,
      `${marker('other', 'other-expired', new Date(NOW.getTime() - 30 * HOUR))}\nserver {}\n`,
    );
    writeFileSync(freshOther, `${marker('other', 'other-fresh', new Date(NOW.getTime() - HOUR))}\nserver {}\n`);
    writeFileSync(userOwned, 'server { listen 9090; }\n');
    writeFileSync(malformed, `${NGINX_MANAGED_MARKER_PREFIX} broken marker\n`);
    mkdirSync(dirEntry);
    writeFileSync(outsideTarget, `${marker('myapp', 'outside', new Date(NOW.getTime() - 30 * HOUR))}\n`);
    symlinkSync(outsideTarget, symlinkEntry);

    const scan = spawnSync('bash', ['-c', buildNginxConfScanScript({ confDir, sudo: false })], { encoding: 'utf8' });
    assert.equal(scan.status, 0, scan.stderr);
    const parsed = parseNginxConfScanOutput(scan.stdout);
    const byName = new Map(parsed.map((c) => [c.path.slice(confDir.length + 1), c]));
    assert.equal(byName.get('myapp.conf')?.kind, 'file');
    assert.equal(byName.get('link.conf')?.kind, 'symlink');
    assert.equal(byName.get('dir.conf')?.kind, 'directory');
    assert.match(byName.get('myapp-old.conf')?.header ?? '', /^# managed-by: huaweicloud-devkit deploy_nginx /);

    // Selection is driven by the caller clock: exactly the same-project and
    // expired regular files are chosen; the target itself is excluded.
    const selected = selectStaleNginxConfigs(parsed, { targetPath: target, project: 'myapp', now: NOW, confDir });
    assert.deepEqual(
      selected.map((c) => c.path).sort((a, b) => a.localeCompare(b)),
      [expiredOther, oldSameProject].sort((a, b) => a.localeCompare(b)),
    );

    const remove = spawnSync(
      'bash',
      [
        '-c',
        buildNginxConfRemoveScript(
          selected.map((c) => c.path),
          { confDir, sudo: false },
        ),
      ],
      {
        encoding: 'utf8',
      },
    );
    assert.equal(remove.status, 0, remove.stderr);
    assert.equal(existsSync(oldSameProject), false);
    assert.equal(existsSync(expiredOther), false);
    // Everything else survives.
    assert.equal(existsSync(target), true);
    assert.equal(existsSync(freshOther), true);
    assert.equal(existsSync(userOwned), true);
    assert.equal(existsSync(malformed), true);
    assert.equal(existsSync(dirEntry), true);
    assert.equal(existsSync(outsideTarget), true);
    assert.equal(lstatSync(symlinkEntry).isSymbolicLink(), true);
    assert.equal(readlinkSync(symlinkEntry), outsideTarget);
    assert.match(readFileSync(target, 'utf8'), /^# managed-by: huaweicloud-devkit deploy_nginx /);
  },
);

function scanRecord(kind: string, path: string, header?: string): string[] {
  const lines = [`DB_NGINX_CONF_KIND=${kind}`, `DB_NGINX_CONF_PATH_B64=${Buffer.from(path).toString('base64')}`];
  if (header !== undefined) {
    lines.push(`DB_NGINX_CONF_HEADER_B64=${Buffer.from(header).toString('base64')}`);
  }
  return lines;
}

test('deployNginx cleans stale configs and reloads nginx before port probing so the port is reusable in the same call (#951)', async () => {
  const targetPath = `${NGINX_CONF_DIR}/myapp.conf`;
  const oldPath = `${NGINX_CONF_DIR}/myapp-old.conf`;
  const scanStdout = [
    ...scanRecord('file', targetPath, marker('myapp', 'myapp', new Date(Date.now() - 2 * HOUR))),
    ...scanRecord('file', oldPath, marker('myapp', 'myapp-old', new Date(Date.now() - 2 * HOUR))),
  ].join('\n');
  let portOccupied = true;
  const calls: Array<{ kind: string; command: string }> = [];
  const fakeExec: DeployNginxExec = async (_workspaceId, command) => {
    if (command.includes('command -v nginx')) {
      calls.push({ kind: 'nginx-check', command });
      return { stdout: 'INSTALLED', exitCode: 0 };
    }
    if (command.startsWith('CONF_DIR=')) {
      calls.push({ kind: 'scan', command });
      return { stdout: scanStdout, exitCode: 0 };
    }
    if (command.includes('rm --')) {
      calls.push({ kind: 'remove', command });
      portOccupied = false;
      return { stdout: '', exitCode: 0 };
    }
    if (command.includes('ss -tlnp')) {
      calls.push({ kind: 'port-probe', command });
      const inUse = portOccupied && command.includes(':8080 ');
      return { stdout: inUse ? 'IN_USE' : 'FREE', exitCode: 0 };
    }
    if (command.includes('NGINX_EOF')) {
      calls.push({ kind: 'deploy', command });
      return { stdout: 'DB_NGINX_CONFIG_OK=1\nDB_NGINX_T=PASS\n', exitCode: 0 };
    }
    calls.push({ kind: 'tunnel-check', command });
    return { stdout: 'INACTIVE', exitCode: 0 };
  };

  const result = await deployNginx(
    'ws-1',
    { nginxType: 'spa', port: 8080, project: 'myapp', outputDir: 'dist' },
    'root',
    60000,
    fakeExec,
  );

  const kinds = calls.map((c) => c.kind);
  const scanIndex = kinds.indexOf('scan');
  const removeIndex = kinds.indexOf('remove');
  const probeIndex = kinds.indexOf('port-probe');
  assert.ok(scanIndex >= 0 && removeIndex > scanIndex, 'cleanup scan must run and be followed by removal');
  assert.ok(probeIndex > removeIndex, 'cleanup + reload must finish before the first port probe');
  assert.equal(result.ok, true);
  assert.equal(result.port, 8080, 'the port held by the stale config must be reclaimed in this same call');

  const removeCommand = calls[removeIndex]!.command;
  assert.match(removeCommand, /rm -- '\/etc\/nginx\/conf\.d\/myapp-old\.conf'/);
  assert.doesNotMatch(removeCommand, /myapp\.conf/);
  assert.doesNotMatch(removeCommand, /rm\s+[^\n]*\*/);
  assert.match(removeCommand, /nginx -s reload/);

  const deployCommand = calls[kinds.indexOf('deploy')]!.command;
  assert.match(
    deployCommand,
    /^# managed-by: huaweicloud-devkit deploy_nginx project=myapp config=myapp written-at=\d{4}-\d{2}-\d{2}T[\d:.]+Z$/m,
  );
});

test('deployNginx rejects an unknown nginxType before scanning, removing, or probing ports (#951)', async () => {
  const calls: string[] = [];
  const fakeExec: DeployNginxExec = async (_workspaceId, command) => {
    calls.push(command);
    return { stdout: 'INSTALLED', exitCode: 0 };
  };
  await assert.rejects(
    () =>
      deployNginx(
        'ws-1',
        { nginxType: 'bogus', port: 8080, project: 'myapp', outputDir: 'dist' },
        'root',
        60000,
        fakeExec,
      ),
    /unknown nginxType "bogus"/,
  );
  assert.deepEqual(calls, []);
});
