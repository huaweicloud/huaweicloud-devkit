import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

// Pure-helper suite: no server is started here, so no transport seams are
// needed — only absolute-URL imports of the src tree (the win32 pathname
// trap the other suites document).
const srcDir = join(fileURLToPath(new URL('..', import.meta.url)), 'plugins', 'huaweicloud-core', 'src');

const {
  parseServerInstallArgs,
  randomPassword,
  renderSystemdUnit,
  nodeArchiveUrl,
  isSupportedPlatform,
  planServiceCommands,
  DEFAULT_SERVER_INSTALL_PATH,
  DEFAULT_BUSINESS_PORT,
  DEFAULT_TOOL_PORT,
  DEFAULT_SERVER_USER,
  BUSINESS_SERVICE_NAME,
} = await import(pathToFileURL(join(srcDir, 'server-install.ts')).href);
const { verifyAuthPassword } = await import(pathToFileURL(join(srcDir, 'mcp-server-remote.ts')).href);

test('parseServerInstallArgs applies deterministic defaults', () => {
  const opts = parseServerInstallArgs([]);
  assert.equal(opts.installPath, DEFAULT_SERVER_INSTALL_PATH);
  assert.equal(DEFAULT_SERVER_INSTALL_PATH, '/opt/kunpeng');
  assert.equal(opts.port, DEFAULT_BUSINESS_PORT);
  assert.equal(DEFAULT_BUSINESS_PORT, 8088);
  assert.equal(opts.toolPort, DEFAULT_TOOL_PORT);
  assert.equal(DEFAULT_TOOL_PORT, 7088);
  assert.equal(opts.user, DEFAULT_SERVER_USER);
  assert.equal(DEFAULT_SERVER_USER, 'devkit');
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
    '--rotate-password',
  ]);
  assert.equal(opts.installPath, '/opt/x');
  assert.equal(opts.port, 9000);
  assert.equal(opts.toolPort, 9001);
  assert.equal(opts.user, 'svc1');
  assert.equal(opts.rotatePassword, true);
});

test('parseServerInstallArgs rejects invalid input', () => {
  assert.throws(() => parseServerInstallArgs(['--port', '80']), /Invalid --port/);
  assert.throws(() => parseServerInstallArgs(['--tool-port', '70000']), /Invalid --tool-port/);
  assert.throws(() => parseServerInstallArgs(['--port', '8088', '--tool-port', '8088']), /must differ/);
  assert.throws(() => parseServerInstallArgs(['--user', '1bad']), /Invalid --user/);
  assert.throws(() => parseServerInstallArgs(['--unknown']), /Unknown option/);
  assert.throws(() => parseServerInstallArgs(['--port']), /Missing value/);
});

test('randomPassword has expected length, deconfusable charset, and entropy', () => {
  const pw = randomPassword(24);
  assert.equal(pw.length, 24);
  // No 0/O/1/I/l in the alphabet.
  assert.match(pw, /^[A-HJ-NP-Za-km-z2-9]{24}$/);
  assert.notEqual(randomPassword(24), pw);
});

test('renderSystemdUnit pins the bundled dist entry, port, user, and password file', () => {
  const rendered = renderSystemdUnit({
    serviceName: BUSINESS_SERVICE_NAME,
    description: 'test unit',
    nodePath: '/opt/node22/bin/node',
    appEntry: '/opt/kunpeng/devkit/app/plugins/huaweicloud-core/dist/mcp-server.js',
    port: 8088,
    user: 'devkit',
    authPasswordFile: '/opt/kunpeng/devkit/server/.auth-password',
  });
  assert.equal(rendered.unitPath, '/etc/systemd/system/huaweicloud-devkit.service');
  // The unit must run the bundled dist entry (the individual remote-module
  // js is deleted from dist by the build), not the TypeScript sources.
  assert.match(
    rendered.unit,
    /ExecStart=\/opt\/node22\/bin\/node .*dist\/mcp-server\.js --transport remote --port 8088 --host 0\.0\.0\.0 --auth-password-file/,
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
  const enable = plan[0];
  const restart = plan[1];
  assert.ok(enable !== undefined && restart !== undefined);
  assert.equal(enable.cmd, 'systemctl');
  // enable registers boot autostart only — no --now: a single restart is
  // what starts fresh installs AND reloads rewritten files on re-runs.
  assert.deepEqual(enable.args, ['enable', 'huaweicloud-devkit.service', 'huaweicloud-devkit-tool.service']);
  assert.equal(restart.cmd, 'systemctl');
  // Both units restart in a SINGLE call: sequential restarts could fail
  // between them, leaving one unit reloaded and the other untouched.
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
  // no password configured -> auth disabled (open-access default)
  assert.equal(verifyAuthPassword({}, ''), true);
});
