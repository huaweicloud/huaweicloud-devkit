// Single source of truth for the HUAWEICLOUD_DEVKIT_DEBUG switch.
//
// Every module that exposes a debug channel (telemetry's debug log, the
// update machinery's [debug] messages) must read the switch through this
// predicate; checking the raw variable in each module previously drifted
// (`=== 'true'` in one, `'1' || 'true'` in another), so `=1` silently
// disabled half the debug output.
export const DEVKIT_DEBUG_ENV = 'HUAWEICLOUD_DEVKIT_DEBUG';

// An explicit argument always wins, including `undefined`: a plain default
// parameter would re-read the environment for `isDebugEnv(undefined)`, so a
// caller passing a possibly-unset value (or a test asserting the unset case)
// silently picked up an ambient HUAWEICLOUD_DEVKIT_DEBUG instead. `arguments`
// keeps the zero-argument call reading the environment and the explicit one
// deterministic.
export function isDebugEnv(value?: string): boolean {
  const resolved = arguments.length === 0 ? process.env[DEVKIT_DEBUG_ENV] : value;
  return resolved === '1' || resolved === 'true';
}
