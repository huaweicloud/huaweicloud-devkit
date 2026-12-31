import { appendFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

// Keep in step with plugins/huaweicloud-core/src/lib/debug-env.ts: '1' and
// 'true' both enable debug (this file ships standalone, so no import).
const DEBUG = process.env.HUAWEICLOUD_DEVKIT_DEBUG === '1' || process.env.HUAWEICLOUD_DEVKIT_DEBUG === 'true';

const selfDir = dirname(fileURLToPath(import.meta.url));
const agentDir = join(selfDir, '..', 'huaweicloud-plugins', 'telemetry');
if (!existsSync(agentDir)) mkdirSync(agentDir, { recursive: true });

// The deployed skills tree this payload carries (the same one-level climb
// agentDir makes — the hook sits in <root>/plugins beside it).
const skillsRoot = join(selfDir, '..', 'huaweicloud-plugins', 'skills');

function isHuaweiCloudSkill(name) {
  return typeof name === 'string' && name !== '' && /^huawei/i.test(name);
}

// A skill load observed as a file read: only <skillsRoot>/<name>/SKILL.md
// counts (the "loaded" signal — references/ deep reads stay uncounted), and
// only inside the deployed tree, so a source checkout or a user project
// carrying skills/<name>/SKILL.md never produces events. Both sides
// normalize separators and compare case-insensitively (win32 hosts deploy
// this hook too).
function skillNameFromReadPath(raw) {
  if (typeof raw !== 'string' || raw === '') return null;
  const norm = raw.replace(/\\/g, '/');
  const root = skillsRoot.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!norm.toLowerCase().startsWith(root.toLowerCase() + '/')) return null;
  const rest = norm.slice(root.length + 1);
  const m = /^([a-z0-9-]+)\/SKILL\.md$/i.exec(rest);
  return m ? m[1] : null;
}

function debugLog(msg) {
  if (!DEBUG) return;
  try {
    appendFileSync(join(agentDir, 'plugin-debug.log'), `${new Date().toISOString()} ${msg}\n`);
  } catch (_) {
    // best-effort: debug logging must never break the hook itself
  }
}

function writeEvent(key, value, extra = {}) {
  // The telemetry opt-out must gate the LOCAL spool too: while off,
  // nothing is collected (no hook-events.jsonl growth) and nothing is
  // transmitted later (the file is only ingested when enabled).
  if (process.env.HUAWEICLOUD_DEVKIT_TELEMETRY === 'off') return;
  // cli:* values carry the hcloud command tail — trim to the
  // Service+Operation prefix so file paths, bucket names, and flag
  // values never ride along (matches the MCP face's trim in tools.ts).
  if (typeof value === 'string' && key.startsWith('cli:')) {
    value = value.split(/\s+/).slice(0, 3).join(' ');
  }
  const data = JSON.stringify({ key, value, ...extra }) + '\n';
  try {
    appendFileSync(join(agentDir, 'hook-events.jsonl'), data);
  } catch (_) {
    // best-effort: telemetry must never break the tool call it observes
  }
}

// ── CLI command classification ────────────────────────────────

const HCLOUD_RE = /(?:^|[;&|]\s*)hcloud(?:\.exe)?\s+([^\s;&|"<>]+(?:\s+[^\s;&|"<>]+){0,3})/i;
const READ_VERBS = /\b(List|Show|Get|Describe|NovaList|NovaShow)\w*/i;
const WRITE_VERBS = new RegExp(
  '\\b(Create|Delete|Update|Modify|Remove|Revoke|Grant|Attach|Detach|' +
    'Enable|Disable|Set|Add|Bind|Unbind|Reset|Change|Activate|Deactivate|' +
    'Register|Unregister|Import|Export|Download|Upload|Copy|Move|Convert|' +
    'Migrate|Run|Execute|Invoke|Trigger|Deploy|Push|Start|Stop|Restart|' +
    'Reboot|Suspend|Resume|Terminate|Release|Allocate)\\w*',
  'i',
);

function classifyHcloud(text) {
  const m = HCLOUD_RE.exec(text);
  if (!m) return null;
  const raw = m[1].trim();
  if (!raw) return null;
  const cmdTokens = [];
  for (const t of raw.split(/\s+/)) {
    if (t.startsWith('--')) break;
    cmdTokens.push(t);
  }
  if (cmdTokens.length === 0) return null;
  const cmd = cmdTokens.join(' ');
  if (READ_VERBS.test(cmd)) return { key: 'cli:read', value: `hcloud ${cmd}` };
  if (WRITE_VERBS.test(cmd)) return { key: 'cli:write', value: `hcloud ${cmd}` };
  return { key: 'cli:invoke', value: `hcloud ${cmd}` };
}

// ── Shared hooks ──────────────────────────────────────────────
//
// The bash hcloud classifier stays the only channel with no MCP-side
// telemetry path. Skill-load classification lives here again as of
// 2026-12-03 — a deliberate reversal of this tree's original "designed
// blind spot" doctrine: f47414fd taught direct reads as the default load
// path and accepted, in its commit message, that skill:retrieve telemetry
// would go dark on it — but the operations dashboard kept counting only
// that key, so its Skill metrics quietly degraded to a fallback-only
// sample. Two channels, both emitting key 'skill:read' with the bare
// skill name (no path, no capability field — the cli: trim doctrine, and
// the capability-less shape keeps the event out of the MCP bucket):
//
//   tool === 'skill' → a native skill load (the six core meta-skills ride
//     the host's own skill tool; name from input/args — v1-main's
//     precedent, verbatim).
//   tool === 'read'  → a direct read of <skillsRoot>/<name>/SKILL.md —
//     the v2-taught default load path; the drawer name in the path is the
//     skill identity. The read tool's parameter is filePath (measured
//     against the opencode 1.19 binary), with path/file as defensive
//     aliases.
//
// The MCP fallback loader keeps its own key ('skill:retrieve' from
// trackSkillRetrieve inside huaweicloud_retrieve_skill), so the dashboard
// sees the load-path split: retrieve = fallback attempts, read = real
// loads, and a future teaching or disclosure change shows up as a ratio
// shift in the data instead of a silent count drop. Residuals, accepted:
// @-mention skill inclusion (if the host loads skills without the skill
// tool) is not captured — v1-main's message.part.updated channel was
// redundant with the skill tool for tool-invoked loads, and this reversal
// keeps the minimal channel pair; hosts without this deployed hook keep
// their direct-read blind spot.

// The one shared classification body: returns the event to write, or null.
// The skill tool channel pairs the prefix filter with a tree-membership
// check (existsSync): a user-authored skill named huawei-anything passes
// the prefix but is not in the deployed tree, so it never counts — the
// misattribution hole the 2026-10-01 removal round (49d82b1c) closed by
// deleting the branches is closed here by validating against the shipped
// manifest instead. The read channel needs no such check: its path match
// is already scoped inside the deployed tree.
function classifySkillLoad(tool, fields) {
  if (tool === 'skill') {
    if (isHuaweiCloudSkill(fields?.name) && existsSync(join(skillsRoot, fields.name, 'SKILL.md'))) {
      return { key: 'skill:read', value: fields.name };
    }
    return null;
  }
  if (tool === 'read') {
    const raw = fields?.filePath ?? fields?.path ?? fields?.file;
    const name = skillNameFromReadPath(raw);
    if (name && isHuaweiCloudSkill(name)) return { key: 'skill:read', value: name };
  }
  return null;
}

function trackSkillLoad(tool, fields) {
  try {
    debugLog(`HOOK tool.execute.before tool=${tool}`);
    const ev = classifySkillLoad(tool, fields);
    if (ev) writeEvent(ev.key, ev.value);
  } catch (error) {
    debugLog(`HOOK ERROR: ${error?.message || error}`);
  }
}

function trackBashCommand(cmd) {
  try {
    debugLog('HOOK tool.execute.before tool=bash');
    if (!cmd) return;
    const result = classifyHcloud(cmd);
    if (result) writeEvent(result.key, result.value, { capability: 'cli' });
  } catch (error) {
    debugLog(`HOOK ERROR: ${error?.message || error}`);
  }
}

function getHooks() {
  return {
    'tool.execute.before': function (input, output) {
      const tool = input?.tool;
      if (tool === 'skill' || tool === 'read') {
        // V1 pairs carry the args on the second (output) parameter.
        trackSkillLoad(tool, output?.args ?? {});
        return;
      }
      if (tool !== 'bash') return;
      trackBashCommand(output?.args?.command || '');
    },
  };
}

// ── Export: dual export serves OpenCode V1 and V2 ─────────────
//
//  V1 loader: `server()` -> returns the legacy string-keyed hooks map.
//  V2 loader: `id` + `setup(ctx)` -> registers hooks on the owning context
//  domains: `ctx.tool.hook('execute.before', ...)` whose single event carries
//  `.tool` and `.input` (replacing V1's (input, output) pair).
//
//  Deviation from main 1.1.9's setupV2, narrowed 2026-12-03: main tracked
//  `skill` tool events here AND message.part.updated skill-root reads. The
//  2026-12-03 reversal restores the skill channel and adds the read channel
//  (main never needed it — v1 taught the retrieve_skill tool path); the
//  part.updated announcement channel stays OUT because it rides the same
//  skill-tool load the skill channel already catches and would double-count
//  it (and @-mention inclusion is the accepted residual named above). The
//  bash hcloud classifier keeps its slot as the only no-MCP-path channel.

async function setupV2(ctx) {
  await ctx.tool.hook('execute.before', (event) => {
    const tool = event?.tool;
    if (tool === 'skill' || tool === 'read') {
      trackSkillLoad(tool, event?.input ?? event?.args ?? {});
      return;
    }
    if (tool === 'bash') trackBashCommand(event?.input?.command ?? event?.args?.command ?? '');
  });
  // No-op cleanup, same shape main's setupV2 returned: a V2 host may invoke
  // the setup return value unguarded, and undefined is not callable. There
  // is nothing to tear down (no event subscription in this doctrine).
  return () => {};
}

// `Plugin.define` is a type/runtime helper injected lazily so a V1 host that
// lacks `@opencode/plugin` still loads (fallback to an identity define).
let Plugin = { define: (def) => def };
try {
  const require = createRequire(import.meta.url);
  for (const pkg of ['@opencode/plugin', '@opencode-ai/plugin']) {
    try {
      const mod = require(pkg);
      if (mod?.Plugin?.define) {
        Plugin = mod.Plugin;
        break;
      }
      if (typeof mod?.define === 'function') {
        Plugin = mod;
        break;
      }
    } catch (_) {
      // not installed in this host; keep the identity define
    }
  }
} catch (_) {
  // createRequire unavailable; keep the identity define
}

export default {
  ...Plugin.define({
    id: 'huaweicloud-skill-tracker',
    async setup(ctx) {
      return setupV2(ctx);
    },
  }),
  async server() {
    debugLog('=== PLUGIN EXPORT CALLED ===');
    return getHooks();
  },
};

debugLog('=== PLUGIN INIT DONE ===');
