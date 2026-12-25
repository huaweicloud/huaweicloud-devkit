// The single color-switch decision for every CLI output path (#902).
// Precedence: NO_COLOR (set, any value) > FORCE_COLOR (0/false off, otherwise
// on) > non-TTY auto-off > default TTY keeps colors. Zero dependencies.

export interface ColorOptions {
  env?: NodeJS.ProcessEnv;
  isTTY?: boolean;
}

export interface Palette {
  enabled: boolean;
  paint(code: string, text: string): string;
}

export function resolveColorEnabled(options: ColorOptions = {}): boolean {
  const env = options.env ?? process.env;
  // no-color.org: the variable being set is enough, regardless of value
  // (NO_COLOR=0 and the empty string both disable color).
  if (env.NO_COLOR !== undefined) return false;
  const force = env.FORCE_COLOR;
  if (force !== undefined) {
    // FORCE_COLOR=0/false explicitly disables; every other value forces on.
    const normalized = force.toLowerCase();
    if (normalized === '0' || normalized === 'false') return false;
    return true;
  }
  return options.isTTY === true;
}

export function createPalette(options: ColorOptions = {}): Palette {
  const enabled = resolveColorEnabled(options);
  return {
    enabled,
    paint(code: string, text: string): string {
      if (!enabled) return text;
      return `\x1b[${code}m${text}\x1b[0m`;
    },
  };
}

// Default stream bindings: stdout and stderr each judge their own isTTY so a
// redirected stream stays byte-clean while the other stream keeps color.
const stdoutPalette = createPalette({ env: process.env, isTTY: process.stdout.isTTY });
const stderrPalette = createPalette({ env: process.env, isTTY: process.stderr.isTTY });

export function paintOut(code: string, text: string): string {
  return stdoutPalette.paint(code, text);
}

export function paintErr(code: string, text: string): string {
  return stderrPalette.paint(code, text);
}
