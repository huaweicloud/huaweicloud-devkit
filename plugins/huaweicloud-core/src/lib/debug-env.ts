// Single source of truth for the HUAWEICLOUD_DEVKIT_DEBUG switch.
//
// Every module that exposes a debug channel (telemetry's debug log, the
// update machinery's [debug] messages) must read the switch through this
// predicate; checking the raw variable in each module previously drifted
// (`=== 'true'` in one, `'1' || 'true'` in another), so `=1` silently
// disabled half the debug output.
export const DEVKIT_DEBUG_ENV = 'HUAWEICLOUD_DEVKIT_DEBUG';

export function isDebugEnv(value: string | undefined = process.env[DEVKIT_DEBUG_ENV]): boolean {
  return value === '1' || value === 'true';
}
