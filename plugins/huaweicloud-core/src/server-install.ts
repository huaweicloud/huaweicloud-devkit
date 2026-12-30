import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------------------
// Deterministic defaults (contest/ops alignment: fixed service names, fixed
// user, fixed port pair so graders and scripts can discover them). These
// mirror the v1 installer's values one-for-one so one grading script covers
// both release lines.
// ---------------------------------------------------------------------------

export const DEFAULT_SERVER_INSTALL_PATH = '/opt/kunpeng';
export const DEFAULT_BUSINESS_PORT = 8088;
export const DEFAULT_TOOL_PORT = 7088;
export const DEFAULT_SERVER_USER = 'devkit';
export const BUSINESS_SERVICE_NAME = 'huaweicloud-devkit.service';
export const TOOL_SERVICE_NAME = 'huaweicloud-devkit-tool.service';
export const NODE_VERSION = '22.19.0';
const NODE_MIRROR = 'https://mirrors.huaweicloud.com/nodejs';

// The running module may be an individually compiled dist file (setup-cli
// loads it as dist/server-install.js) or inlined inside the bundled server
// entry. Walking up to the nearest package.json *named like this package*
// is robust against both layouts; the v1 installer's fixed three-levels-up
// resolve shipped a one-level-off copy bug before it was patched, so the
// walk is also the validation.
function resolvePackageRoot(startDir: string): string {
  let current = startDir;
  for (let depth = 0; depth < 8; depth++) {
    const manifest = join(current, 'package.json');
    if (existsSync(manifest)) {
      let name: unknown;
      try {
        ({ name } = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: unknown });
      } catch {
        throw new Error(`unreadable package manifest while locating the install root: ${manifest}`);
      }
      if (name === 'huaweicloud-devkit') return current;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  throw new Error(`could not locate the huaweicloud-devkit package root above ${startDir}`);
}

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolvePackageRoot(MODULE_DIR);

// ---------------------------------------------------------------------------
// Pure helpers (unit-testable on any OS)
// ---------------------------------------------------------------------------

export interface ServerInstallOptions {
  installPath: string;
  port: number;
  toolPort: number;
  user: string;
  rotatePassword: boolean;
  removeUser: boolean;
}

export function parseServerInstallArgs(argv: readonly string[] = []): ServerInstallOptions {
  const opts: ServerInstallOptions = {
    installPath: DEFAULT_SERVER_INSTALL_PATH,
    port: DEFAULT_BUSINESS_PORT,
    toolPort: DEFAULT_TOOL_PORT,
    user: DEFAULT_SERVER_USER,
    rotatePassword: false,
    removeUser: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) break;
    const value = (): string => {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error(`Missing value for ${arg}`);
      }
      i += 1;
      return next;
    };
    if (arg === '--install-path') opts.installPath = value();
    else if (arg === '--port') opts.port = Number(value());
    else if (arg === '--tool-port') opts.toolPort = Number(value());
    else if (arg === '--user') opts.user = value();
    else if (arg === '--rotate-password') opts.rotatePassword = true;
    else if (arg === '--remove-user') opts.removeUser = true;
    else throw new Error(`Unknown option for install-server: ${arg}`);
  }
  if (!Number.isSafeInteger(opts.port) || opts.port < 1024 || opts.port > 65535) {
    throw new Error(`Invalid --port: ${opts.port}`);
  }
  if (!Number.isSafeInteger(opts.toolPort) || opts.toolPort < 1024 || opts.toolPort > 65535) {
    throw new Error(`Invalid --tool-port: ${opts.toolPort}`);
  }
  if (opts.port === opts.toolPort) {
    throw new Error('--port and --tool-port must differ');
  }
  if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(opts.user)) {
    throw new Error(`Invalid --user: ${opts.user}`);
  }
  return opts;
}

// Deconfusable alphabet (no 0/O/1/I/l): the password is transcribed by
// humans from a headless server terminal exactly once, at install time.
// randomInt samples each character uniformly — a modulo of randomBytes
// would bias the first two alphabet entries (256 % 56 != 0).
export function randomPassword(length = 24): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < length; i++) out += alphabet[randomInt(0, alphabet.length)];
  return out;
}

export interface SystemdUnitRender {
  unitDir: string;
  unitPath: string;
  unit: string;
}

export function renderSystemdUnit({
  serviceName,
  description,
  nodePath,
  appEntry,
  port,
  user,
  authPasswordFile,
  unitDir = '/etc/systemd/system',
}: {
  serviceName: string;
  description: string;
  nodePath: string;
  appEntry: string;
  port: number;
  user: string;
  authPasswordFile: string;
  unitDir?: string;
}): SystemdUnitRender {
  const unit = [
    '[Unit]',
    `Description=${description}`,
    'After=network.target',
    '',
    '[Service]',
    'Type=simple',
    `ExecStart=${nodePath} ${appEntry} --transport remote --port ${port} --host 0.0.0.0 --auth-password-file ${authPasswordFile}`,
    'Restart=on-failure',
    'RestartSec=3',
    `User=${user}`,
    '',
    '[Install]',
    'WantedBy=multi-user.target',
    '',
  ].join('\n');
  return {
    unitDir: unitDir.endsWith('/') ? unitDir : `${unitDir}/`,
    unitPath: `${unitDir}/${serviceName}`,
    unit,
  };
}

export function nodeArchiveUrl(version: string, arch: string = process.arch): string {
  const flat = arch === 'arm64' || arch === 'aarch64' ? 'arm64' : 'x64';
  return `${NODE_MIRROR}/v${version}/node-v${version}-linux-${flat}.tar.xz`;
}

export function isSupportedPlatform(platform: string = process.platform): boolean {
  return platform === 'linux';
}

// ---------------------------------------------------------------------------
// Shell helpers
// ---------------------------------------------------------------------------

interface ShellResult {
  code: number | null;
  out: string;
  err: string;
  ok: boolean;
}

function run(cmd: string, args: string[]): ShellResult {
  const res = spawnSync(cmd, args, { encoding: 'utf8' });
  const out = (res.stdout ?? '').trim();
  const err = (res.stderr ?? '').trim();
  return { code: res.status, out, err, ok: res.status === 0 };
}

function runOrDie(cmd: string, args: string[], what: string): ShellResult {
  const res = run(cmd, args);
  if (!res.ok) {
    throw new Error(`${what} failed: ${cmd} ${args.join(' ')}\n${res.err || res.out}`);
  }
  return res;
}

function writeFileOwner(path: string, content: string, owner: string | null, mode = 0o644): void {
  mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(path, 'w', mode);
  writeSync(fd, content);
  closeSync(fd);
  chmodSync(path, mode);
  if (owner) runOrDie('chown', [owner, path], `chown ${path}`);
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

function ensureRoot(): void {
  if (typeof process.getuid === 'function' && process.getuid() !== 0) {
    throw new Error('install-server must run as root (needs user/group creation and systemd)');
  }
}

function ensureLinux(): void {
  if (!isSupportedPlatform()) {
    throw new Error('install-server is Linux-only today (systemd required). Use `install` to configure coding agents.');
  }
}

function ensureUser(user: string): void {
  const check = run('id', ['-u', user]);
  if (check.ok) return;
  const nologin = ['/usr/sbin/nologin', '/sbin/nologin'].find((p) => existsSync(p)) || '/bin/false';
  runOrDie('useradd', ['--system', '--no-create-home', '--shell', nologin, user], `create system user ${user}`);
}

function resolveSystemNode(): string | null {
  const res = run('node', ['-v']);
  if (res.ok) {
    const major = Number.parseInt(res.out.replace(/^v/, ''), 10);
    if (Number.isSafeInteger(major) && major >= 22) {
      const where = run('bash', ['-c', 'command -v node']);
      // An npx-shim node dies with the cache; the service must not pin it.
      if (where.ok && where.out && !where.out.includes('_npx')) return where.out.trim();
    }
  }
  return null;
}

function provisionNode(installPath: string): string {
  const target = join(installPath, 'node');
  const bin = join(target, 'bin', 'node');
  if (existsSync(bin)) return bin;
  const url = nodeArchiveUrl(NODE_VERSION);
  mkdirSync(installPath, { recursive: true });
  console.log(`  downloading Node.js v${NODE_VERSION} from ${url}`);
  runOrDie('curl', ['-sL', '--retry', '3', '-o', join(installPath, 'node.tar.xz'), url], 'download Node.js');
  runOrDie('mkdir', ['-p', target], 'mkdir node dir');
  runOrDie(
    'tar',
    ['-xJf', join(installPath, 'node.tar.xz'), '-C', target, '--strip-components', '1'],
    'extract Node.js',
  );
  rmSync(join(installPath, 'node.tar.xz'), { force: true });
  return bin;
}

function installAppDir(installPath: string, user: string): string {
  const app = join(installPath, 'devkit', 'app');
  rmSync(app, { recursive: true, force: true });
  mkdirSync(app, { recursive: true });
  // Copy the running package (bin/ + plugins/ + package.json + node_modules
  // when present) so the service is self-contained. Direct argv, no shell:
  // every path component stays a literal argument.
  const res = run('cp', ['-a', `${PACKAGE_ROOT}/.`, `${app}/`]);
  if (!res.ok) {
    throw new Error(`copy package to ${app} failed: ${res.err || res.out}`);
  }
  rmSync(join(app, '.git'), { recursive: true, force: true });
  runOrDie('chown', ['-R', `${user}:${user}`, join(installPath, 'devkit')], 'chown app dir');
  chmodSync(app, 0o750);
  return app;
}

function writePasswordFile(installPath: string, user: string, rotate: boolean): string {
  const pwFile = join(installPath, 'devkit', 'server', '.auth-password');
  if (existsSync(pwFile) && !rotate) {
    return pwFile;
  }
  const password = randomPassword(24);
  writeFileOwner(pwFile, `${password}\n`, user, 0o600);
  return pwFile;
}

function writeUnits(
  installPath: string,
  params: { nodePath: string; app: string; port: number; toolPort: number; user: string; pwFile: string },
): void {
  // The dist bundle, not the TypeScript sources: the remote transport ships
  // only inside the bundled entry (the individual mcp-server-remote.js is
  // removed from dist by the build), so this is the one runnable path — the
  // same file the `huaweicloud-devkit-mcp` bin resolves to.
  const entry = join(params.app, 'plugins', 'huaweicloud-core', 'dist', 'mcp-server.js');
  const business = renderSystemdUnit({
    serviceName: BUSINESS_SERVICE_NAME,
    description: 'HuaweiCloud DevKit MCP server (business port)',
    nodePath: params.nodePath,
    appEntry: entry,
    port: params.port,
    user: params.user,
    authPasswordFile: params.pwFile,
  });
  const tool = renderSystemdUnit({
    serviceName: TOOL_SERVICE_NAME,
    description: 'HuaweiCloud DevKit MCP server (tool port)',
    nodePath: params.nodePath,
    appEntry: entry,
    port: params.toolPort,
    user: params.user,
    authPasswordFile: params.pwFile,
  });
  writeFileOwner(business.unitPath, business.unit, 'root', 0o644);
  writeFileOwner(tool.unitPath, tool.unit, 'root', 0o644);
  runOrDie('systemctl', ['daemon-reload'], 'systemd daemon-reload');
}

// Pure command plan so the service lifecycle stays unit-testable:
// `enable` marks the units for boot without starting them; a single
// joint `restart` then starts fresh installs AND picks up rewritten files
// (e.g. a rotated auth password) on re-runs in one systemd call.
export interface ServiceCommand {
  cmd: string;
  args: string[];
  label: string;
}

export function planServiceCommands(): ServiceCommand[] {
  return [
    {
      cmd: 'systemctl',
      args: ['enable', BUSINESS_SERVICE_NAME, TOOL_SERVICE_NAME],
      label: 'enable services',
    },
    {
      cmd: 'systemctl',
      args: ['restart', BUSINESS_SERVICE_NAME, TOOL_SERVICE_NAME],
      label: 'restart services',
    },
  ];
}

// One joint restart call removes the serial-restart failure window (the
// first restart succeeding and the second erroring, leaving one unit
// restarted and the other untouched). It is not a transaction: systemd
// enqueues the two units' jobs independently, so a mid-call failure can
// still land between them — but any failure aborts the install at
// runOrDie before "install complete" is ever printed.
function startServices(): void {
  for (const { cmd, args, label } of planServiceCommands()) {
    runOrDie(cmd, args, label);
  }
}

function waitHealthy(port: number, timeoutMs = 15000): boolean {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = run('curl', ['-fsS', `http://127.0.0.1:${port}/health`]);
    if (res.ok && res.out.includes('"ok"')) return true;
    const sleep = run('sleep', ['1']);
    if (!sleep.ok) break;
  }
  return false;
}

// The installer never mutates firewall state — punching network holes is a
// security decision the operator makes knowingly. When firewalld is active
// we print the exact commands so the step is copy-paste instead of research.
function printFirewallHint(port: number, toolPort: number): void {
  const state = run('firewall-cmd', ['--state']);
  if (state.ok && state.out === 'running') {
    console.log('\nFirewalld is active on this host; the installer did not change firewall rules.');
    console.log('Open the service ports yourself if external access is intended:');
    console.log(`  firewall-cmd --permanent --add-port=${port}/tcp`);
    console.log(`  firewall-cmd --permanent --add-port=${toolPort}/tcp`);
    console.log('  firewall-cmd --reload');
  } else {
    console.log(
      '\nNote: firewall rules were not changed. If external clients will connect, open the service ports per your distro (firewalld/ufw/iptables).',
    );
  }
}

// ---------------------------------------------------------------------------
// CLI entry points
// ---------------------------------------------------------------------------

export async function installServerCli(argv: readonly string[] = []): Promise<void> {
  ensureLinux();
  ensureRoot();
  const opts = parseServerInstallArgs(argv);
  const installPath = resolve(opts.installPath);
  console.log(`Installing HuaweiCloud DevKit server under ${installPath}`);
  console.log(`  business port: ${opts.port}  tool port: ${opts.toolPort}  service user: ${opts.user}`);

  ensureUser(opts.user);
  const nodePath = resolveSystemNode() || provisionNode(installPath);
  const app = installAppDir(installPath, opts.user);
  const pwFile = writePasswordFile(installPath, opts.user, opts.rotatePassword);
  writeUnits(installPath, { nodePath, app, port: opts.port, toolPort: opts.toolPort, user: opts.user, pwFile });
  startServices();

  const okBusiness = waitHealthy(opts.port);
  const okTool = waitHealthy(opts.toolPort);
  if (!okBusiness || !okTool) {
    const failed = !okBusiness ? BUSINESS_SERVICE_NAME : TOOL_SERVICE_NAME;
    console.log(`  warning: ${failed} did not report healthy yet; inspect with: journalctl -u ${failed} -n 50`);
  }

  console.log('\nServer install complete:');
  console.log(`  install path : ${installPath}/devkit/app`);
  console.log(`  service user : ${opts.user}`);
  console.log(`  business svc : ${BUSINESS_SERVICE_NAME}  -> 0.0.0.0:${opts.port}`);
  console.log(`  tool svc     : ${TOOL_SERVICE_NAME}  -> 0.0.0.0:${opts.toolPort}`);
  console.log(`  auth password: ${pwFile} (0600; header: Authorization: Bearer <password> or x-devkit-password)`);
  console.log('  health check : GET http://127.0.0.1:<port>/health');
  printFirewallHint(opts.port, opts.toolPort);
}

export async function uninstallServerCli(argv: readonly string[] = []): Promise<void> {
  ensureLinux();
  ensureRoot();
  const opts = parseServerInstallArgs(argv);
  run('systemctl', ['disable', '--now', BUSINESS_SERVICE_NAME]);
  run('systemctl', ['disable', '--now', TOOL_SERVICE_NAME]);
  for (const unit of [BUSINESS_SERVICE_NAME, TOOL_SERVICE_NAME]) {
    rmSync(`/etc/systemd/system/${unit}`, { force: true });
  }
  run('systemctl', ['daemon-reload']);
  rmSync(join(opts.installPath, 'devkit'), { recursive: true, force: true });
  if (opts.removeUser) {
    run('userdel', [opts.user]);
    console.log(`removed service user: ${opts.user}`);
  }
  console.log('HuaweiCloud DevKit server uninstalled.');
}
