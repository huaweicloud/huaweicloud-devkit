import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

process.env.HUAWEICLOUD_SKIP_HCLOUD_PREINSTALL = '1';
process.env.HUAWEICLOUD_DEVKIT_SKIP_UPDATE = '1';

const srcDir = join(import.meta.dirname, '..', 'plugins', 'huaweicloud-core', 'src');
const {
  parseServerInstallArgs,
  randomPassword,
  renderSystemdUnit,
  nodeArchiveUrl,
  isSupportedPlatform,
  planServiceCommands,
} = await import(pathToFileURL(join(srcDir, 'server-install.mjs')).href);
const { verifyAuthPassword, startRemoteServer } = await import(
  pathToFileURL(join(srcDir, 'mcp-server-remote.mjs')).href
);

test('parseServerInstallArgs applies deterministic defaults', () => {
  const opts = parseServerInstallArgs([]);
  assert.equal(opts.installPath, '/opt/kunpeng');
  assert.equal(opts.port, 8088);
  assert.equal(opts.toolPort, 7088);
  assert.equal(opts.user, 'devkit');
  assert.equal(opts.rotatePassword, false);
  assert.equal(opts.removeUser, false);
});

test('parseServerInstallArgs accepts overrides', () => {
  const opts = parseServerInstallArgs([
    '--install-path',
    '/opt/x',
    '--port',
    '9000',
    '--tool-port',
    '9001',
    '--user',
    'svc1',
  ]);
  assert.equal(opts.installPath, '/opt/x');
  assert.equal(opts.port, 9000);
  assert.equal(opts.toolPort, 9001);
  assert.equal(opts.user, 'svc1');
});

test('parseServerInstallArgs rejects invalid input', () => {
  assert.throws(() => parseServerInstallArgs(['--port', '80']), /Invalid --port/);
  assert.throws(() => parseServerInstallArgs(['--tool-port', '70000']), /Invalid --tool-port/);
  assert.throws(() => parseServerInstallArgs(['--port', '8088', '--tool-port', '8088']), /must differ/);
  assert.throws(() => parseServerInstallArgs(['--user', '1bad']), /Invalid --user/);
  assert.throws(() => parseServerInstallArgs(['--unknown']), /Unknown option/);
  assert.throws(() => parseServerInstallArgs(['--port']), /Missing value/);
});

test('randomPassword has expected length and charset', () => {
  const pw = randomPassword(24);
  assert.equal(pw.length, 24);
  assert.match(pw, /^[A-HJ-NP-Za-km-z2-9]{24}$/);
  assert.notEqual(randomPassword(24), pw);
});

test('renderSystemdUnit pins node, entry, port, user and password file', () => {
  const rendered = renderSystemdUnit({
    serviceName: 'huaweicloud-devkit.service',
    description: 'test unit',
    nodePath: '/opt/node22/bin/node',
    appEntry: '/opt/kunpeng/devkit/app/plugins/huaweicloud-core/src/mcp-server.mjs',
    port: 8088,
    user: 'devkit',
    authPasswordFile: '/opt/kunpeng/devkit/server/.auth-password',
  });
  assert.equal(rendered.unitPath, '/etc/systemd/system/huaweicloud-devkit.service');
  assert.match(
    rendered.unit,
    /ExecStart=\/opt\/node22\/bin\/node .*mcp-server\.mjs --transport remote --port 8088 --host 0\.0\.0\.0 --auth-password-file/,
  );
  assert.match(rendered.unit, /User=devkit/);
  assert.match(rendered.unit, /WantedBy=multi-user\.target/);
});

test('nodeArchiveUrl maps process architectures', () => {
  assert.equal(
    nodeArchiveUrl('22.19.0', 'arm64'),
    'https://mirrors.huaweicloud.com/nodejs/v22.19.0/node-v22.19.0-linux-arm64.tar.xz',
  );
  assert.equal(
    nodeArchiveUrl('22.19.0', 'x64'),
    'https://mirrors.huaweicloud.com/nodejs/v22.19.0/node-v22.19.0-linux-x64.tar.xz',
  );
});

test('isSupportedPlatform only allows linux', () => {
  assert.equal(isSupportedPlatform('linux'), true);
  assert.equal(isSupportedPlatform('win32'), false);
  assert.equal(isSupportedPlatform('darwin'), false);
});

test('planServiceCommands: enable then one joint restart covering both units', () => {
  const plan = planServiceCommands();
  assert.ok(Array.isArray(plan) && plan.length === 2);

  const [enable, restart] = plan;
  assert.equal(enable.cmd, 'systemctl');
  assert.deepEqual(enable.args, ['enable', 'huaweicloud-devkit.service', 'huaweicloud-devkit-tool.service']);
  assert.equal(restart.cmd, 'systemctl');
  // Both units must be restarted in a SINGLE call so a failure cannot leave
  // one service on the old password and the other on the new one.
  assert.deepEqual(restart.args, ['restart', 'huaweicloud-devkit.service', 'huaweicloud-devkit-tool.service']);
  // Restart must be the last step: it is what makes rotated credentials effective.
  assert.ok(plan.indexOf(restart) > plan.indexOf(enable));
});

test('verifyAuthPassword accepts bearer and direct header, rejects wrong or missing', () => {
  assert.equal(verifyAuthPassword({ authorization: 'Bearer secret123' }, 'secret123'), true);
  assert.equal(verifyAuthPassword({ 'x-devkit-password': 'secret123' }, 'secret123'), true);
  assert.equal(verifyAuthPassword({}, 'secret123'), false);
  assert.equal(verifyAuthPassword({ authorization: 'Bearer wrong' }, 'secret123'), false);
  assert.equal(verifyAuthPassword({ authorization: 'Basic abc' }, 'secret123'), false);
  // no password configured -> auth disabled
  assert.equal(verifyAuthPassword({}, ''), true);
});

test('remote server enforces password auth and exposes /health', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hdk-server-'));
  const pwFile = join(dir, '.auth-password');
  writeFileSync(pwFile, 'test-password-42\n');
  const started = await startRemoteServer({ port: 0, host: '127.0.0.1', authPasswordFile: pwFile });
  const base = `http://127.0.0.1:${started.port}`;
  try {
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);

    const denied = await fetch(`${base}/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    assert.equal(denied.status, 401);

    const okBearer = await fetch(`${base}/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: 'Bearer test-password-42',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    assert.equal(okBearer.status, 200);

    const okHeader = await fetch(`${base}/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-devkit-password': 'test-password-42',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    });
    assert.equal(okHeader.status, 200);
  } finally {
    await new Promise((resolve) => started.server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('remote server without auth file keeps open access', async () => {
  const started = await startRemoteServer({ port: 0, host: '127.0.0.1' });
  const base = `http://127.0.0.1:${started.port}`;
  try {
    const res = await fetch(`${base}/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    assert.equal(res.status, 200);
  } finally {
    await new Promise((resolve) => started.server.close(resolve));
  }
});
