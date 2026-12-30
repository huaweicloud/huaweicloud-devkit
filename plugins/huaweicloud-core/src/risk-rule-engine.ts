import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { asText } from './lib/as-text.ts';
import { asRecord } from './lib/as-record.ts';
import { redactEvidenceText } from './safety/redact.ts';
import { decodeAnsiCSpans } from './safety/shell-text.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const defaultRulesPath = join(__dirname, '..', 'safety', 'rules', 'cloud-risk-rules.json');

// The shipped catalog only authors `deny` and `warn`; `info` is kept because the
// rank table below defines it and future rules may use it.
export type Severity = 'deny' | 'warn' | 'info';

const SEVERITY_RANK: Record<Severity, number> = {
  deny: 3,
  warn: 2,
  info: 1,
};

export interface RiskRuleCondition {
  field?: string;
  regex: string;
}

export interface RiskRuleMatch {
  all?: RiskRuleCondition[];
  any?: RiskRuleCondition[];
  none?: RiskRuleCondition[];
  // Optional match scope: `block` evaluates the conditions against the whole
  // text and each brace-balanced block inside it (#1158 D4-21).
  scope?: 'block';
}

export interface RiskRule {
  id: string;
  title: string;
  category: string;
  severity: Severity;
  stages: string[];
  match: RiskRuleMatch;
  message: string;
  remediation: string;
}

export interface RiskCatalog {
  version?: string;
  rules: RiskRule[];
}

export interface RiskFinding {
  ruleId: string;
  title: string;
  category: string;
  severity: Severity;
  message: string;
  remediation: string;
  source: string;
  evidence: string;
}

export interface RiskEvaluation {
  decision: 'allow' | 'warn' | 'deny';
  findings: RiskFinding[];
  risk?: string;
}

export interface RiskDecision {
  decision: 'allow' | 'warn' | 'deny';
  risk?: string;
  reason?: string;
  service?: string;
  operation?: string;
  args?: string[];
  blockedByRiskRule?: boolean;
  findings?: RiskFinding[];
  warnings?: RiskFinding[];
}

export interface RiskRuleOptions {
  path?: string;
  catalog?: RiskCatalog;
  // The unparsed-shell fail-closed gate is a COMMAND-EXECUTION-SURFACE
  // control (#673 item 2): the PreToolUse hooks pass false for non-command
  // tool payloads (Write/Edit content, JSON text) so prose never denies.
  // Default true — a direct evaluateCommandRisk caller is classifying a
  // command that a shell may execute.
  failClosedUnparsedShell?: boolean;
}

// Unknown severities normalize to 'info' (rank 1). The shipped JSON only emits
// deny/warn, so this branch is unreachable for valid catalogs.
function toSeverity(value: unknown): Severity {
  return value === 'deny' || value === 'warn' || value === 'info' ? value : 'info';
}

function toCondition(value: unknown): RiskRuleCondition {
  const raw = asRecord(value);
  return {
    field: typeof raw.field === 'string' ? raw.field : undefined,
    regex: typeof raw.regex === 'string' ? raw.regex : '',
  };
}

function toConditionList(value: unknown): RiskRuleCondition[] | undefined {
  return Array.isArray(value) ? value.map((condition) => toCondition(condition)) : undefined;
}

function toMatch(value: unknown): RiskRuleMatch {
  const raw = asRecord(value);
  return {
    all: toConditionList(raw.all),
    any: toConditionList(raw.any),
    none: toConditionList(raw.none),
    scope: raw.scope === 'block' ? 'block' : undefined,
  };
}

function toRule(value: unknown): RiskRule {
  const raw = asRecord(value);
  return {
    id: typeof raw.id === 'string' ? raw.id : '',
    title: typeof raw.title === 'string' ? raw.title : '',
    category: typeof raw.category === 'string' ? raw.category : '',
    severity: toSeverity(raw.severity),
    stages: Array.isArray(raw.stages) ? raw.stages.filter((stage): stage is string => typeof stage === 'string') : [],
    match: toMatch(raw.match),
    message: typeof raw.message === 'string' ? raw.message : '',
    remediation: typeof raw.remediation === 'string' ? raw.remediation : '',
  };
}

function toCatalog(value: unknown): RiskCatalog {
  const raw = asRecord(value);
  return {
    version: typeof raw.version === 'string' ? raw.version : undefined,
    rules: Array.isArray(raw.rules) ? raw.rules.map((rule) => toRule(rule)) : [],
  };
}

export function loadRiskRules(options: RiskRuleOptions = {}): RiskCatalog {
  const path = options.path || defaultRulesPath;
  return toCatalog(JSON.parse(readFileSync(path, 'utf8')));
}

function redactEvidence(text: unknown): string {
  return redactEvidenceText(text);
}

function normalizeText(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value, null, 2);
}

// Deliberately JSON-shaped input that does not parse is an unreadable plan /
// artifact, not a benign plain-text file: fail closed instead of letting the
// regex catalog find nothing and report allow (#651).
function malformedJsonReason(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined;
  try {
    JSON.parse(trimmed);
    return undefined;
  } catch {
    try {
      JSON.parse(normalizeRuleText(trimmed));
      return undefined;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }
}

function artifactContent(artifact: unknown): string | undefined {
  if (typeof artifact === 'string') return artifact;
  if (artifact && typeof artifact === 'object' && !Array.isArray(artifact)) {
    const content = (artifact as { content?: unknown }).content;
    if (typeof content === 'string') return content;
  }
  return undefined;
}

interface EvaluationContext {
  text: string;
  command?: string;
  path?: string;
  content?: string;
  plan?: string;
  candidates: Map<string, string[]>;
  [key: string]: string | Map<string, string[]> | undefined;
}

function evaluationContext(stage: string, input: unknown): EvaluationContext {
  const record = asRecord(input);
  const base = { candidates: new Map<string, string[]>() };
  if (stage === 'command') {
    const command = normalizeText(record.command || record.text || '');
    return { ...base, text: command, command };
  }
  if (stage === 'artifact') {
    if (typeof input === 'string') return { ...base, text: input, path: '', content: input };
    const path = asText(record.path || '');
    const content = normalizeText(record.content || '');
    return { ...base, text: `${path}\n${content}`, path, content };
  }
  if (stage === 'deploy_plan') {
    const plan = normalizeText(record.plan || record.text || input);
    return { ...base, text: plan, plan };
  }
  return { ...base, text: normalizeText(input) };
}

// Shell-transcribed commands and nested JSON artifacts arrive with escaped
// quotes (`\"Action\":` / `{\"privileged\":true}`) — the spelling a shell or
// an embedded JSON string actually produces. The catalog's JSON-shaped rules
// were authored against the unescaped spelling, so a backslash between the
// key and the quote made deny-severity rules (IAM administrator grants, OBS
// anonymous writes, privileged containers) silently miss. Matching therefore
// tests the raw value AND a quote-unescaped shadow; evidence/display keep the
// raw text. Only quote-adjacent backslashes are folded, so Windows paths are
// untouched.
function normalizeRuleText(text: string): string {
  return text.replace(/\\+(["'])/g, '$1');
}

// Exclusive end of an ANSI-C `$'…'` span starting at the `$` (index `start`).
// `\'` and `\\` do not close the span; an unterminated span runs to the end.
function findAnsiCQuoteEnd(text: string, start: number): number {
  let j = start + 2;
  while (j < text.length) {
    if (text[j] === '\\' && j + 1 < text.length) {
      j += 2;
      continue;
    }
    if (text[j] === "'") return j + 1;
    j++;
  }
  return text.length;
}

// Quote-aware word split for a command substitution body: removes shell
// quoting and glues adjacent fragments (`E'CS'` → `ECS`), honoring backslash
// escapes. ANSI-C `$'…'` spans are one quoted word with their escapes decoded
// (`\n`/`\t` whitespace included), matching bash argv boundaries. Text only —
// no shell is executed.
function splitShellWords(text: string): string[] {
  const words: string[] = [];
  let current = '';
  let started = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (/\s/.test(ch)) {
      if (started) {
        words.push(current);
        current = '';
        started = false;
      }
      i++;
      continue;
    }
    started = true;
    if (ch === '$' && text[i + 1] === "'") {
      const end = findAnsiCQuoteEnd(text, i);
      const closed = end > i + 2 && text[end - 1] === "'";
      const body = text.slice(i + 2, closed ? end - 1 : end);
      current += decodeShellEscapes(body);
      i = end;
      continue;
    }
    if (ch === "'") {
      i++;
      while (i < text.length && text[i] !== "'") {
        current += text[i];
        i++;
      }
      if (i < text.length) i++;
      continue;
    }
    if (ch === '"') {
      i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\' && i + 1 < text.length && /["\\$`\n]/.test(text[i + 1]!)) {
          current += text[i + 1];
          i += 2;
          continue;
        }
        current += text[i];
        i++;
      }
      if (i < text.length) i++;
      continue;
    }
    if (ch === '\\' && i + 1 < text.length) {
      current += text[i + 1];
      i += 2;
      continue;
    }
    current += ch;
    i++;
  }
  if (started) words.push(current);
  return words;
}

// Backslash escape decoding for echo -e and printf format strings. Conservative
// on unknown escapes (keeps the escaped character) so paths stay recognizable.
function decodeShellEscapes(text: string): string {
  const simple: Record<string, string> = {
    a: String.fromCodePoint(0x07),
    b: '\b',
    e: String.fromCodePoint(0x1b),
    f: '\f',
    n: '\n',
    r: '\r',
    t: '\t',
    v: '\v',
    '0': '\0',
    '\\': '\\',
    "'": "'",
    '"': '"',
  };
  return text.replace(
    /\\(x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|[0-7]{1,3}|[\s\S])/g,
    (_match, body: string) => {
      const kind = body[0]!;
      if (kind === 'x' || kind === 'u' || kind === 'U') {
        const value = Number.parseInt(body.slice(1), 16);
        return Number.isFinite(value) && value <= 0x10ffff ? String.fromCodePoint(value) : body.slice(1);
      }
      if (/^[0-7]+$/.test(body)) return String.fromCharCode(Number.parseInt(body, 8) & 0xff);
      return simple[body] ?? body;
    },
  );
}

// Bash echo -e / printf %b octal semantics differ from ANSI-C/printf-format
// escapes (#673 item 2 QA P0-1). In these two contexts bash treats a
// `\0nnn` escape as up to THREE octal digits AFTER the leading 0 (`\0101` →
// 'A', `\0123` → 'S'); a bare `\nnn` is NOT octal for `echo -e` (kept literal
// `\101`) while `printf %b` accepts both forms (masked to the low 8 bits).
// `\c` stops output; unknown escapes stay literal (`\q`). Mirrors
// decode_bash_escapes in hooks/huaweicloud-safety.py.
function decodeBashEscapes(text: string, mode: 'echo' | 'printfB'): string {
  const simple: Record<string, string> = {
    a: String.fromCodePoint(0x07),
    b: '\b',
    e: String.fromCodePoint(0x1b),
    E: String.fromCodePoint(0x1b),
    f: '\f',
    n: '\n',
    r: '\r',
    t: '\t',
    v: '\v',
    '\\': '\\',
    "'": "'",
    '"': '"',
  };
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch !== '\\' || i + 1 >= text.length) {
      out += ch;
      i++;
      continue;
    }
    const next = text[i + 1]!;
    if (next === 'c') break;
    if (next === '0') {
      const m = /^0([0-7]{0,3})/.exec(text.slice(i + 1));
      if (m) {
        const digits = m[1] ?? '';
        out += String.fromCharCode(Number.parseInt(digits || '0', 8) & 0xff);
        i += 1 + m[0].length;
        continue;
      }
    } else if (mode === 'printfB' && next >= '1' && next <= '7') {
      const m = /^([0-7]{1,3})/.exec(text.slice(i + 1));
      if (m) {
        out += String.fromCharCode(Number.parseInt(m[0], 8) & 0xff);
        i += 1 + m[0].length;
        continue;
      }
    }
    if (next === 'x') {
      const m = /^x([0-9a-fA-F]{1,2})/.exec(text.slice(i + 1));
      if (m) {
        out += String.fromCodePoint(Number.parseInt(m[1]!, 16));
        i += 1 + m[0].length;
        continue;
      }
    }
    if (next === 'u' || next === 'U') {
      const max = next === 'u' ? 4 : 8;
      const m = new RegExp(`^${next}([0-9a-fA-F]{1,${max}})`).exec(text.slice(i + 1));
      if (m) {
        const value = Number.parseInt(m[1]!, 16);
        if (Number.isFinite(value) && value <= 0x10ffff) {
          out += String.fromCodePoint(value);
          i += 1 + m[0].length;
          continue;
        }
      }
    }
    const mapped = simple[next];
    if (mapped !== undefined) {
      out += mapped;
      i += 2;
      continue;
    }
    out += '\\' + next;
    i += 2;
  }
  return out;
}

function echoOutput(words: string[]): string {
  let i = 0;
  let escape = false;
  while (i < words.length && /^-[neE]+$/.test(words[i]!)) {
    if (words[i]!.includes('e')) escape = true;
    if (words[i]!.includes('E')) escape = false;
    i++;
  }
  if (words[i] === '--') i++;
  const joined = words.slice(i).join(' ');
  // Bash command substitution drops NUL bytes from the captured output.
  return (escape ? decodeBashEscapes(joined, 'echo') : joined).replace(/\0/g, '');
}

const PRINTF_SPEC_RE = /^%([-+ #0']*)(\*|\d+)?(?:\.(\*|\d+))?([sb])/;

interface ShellParseState {
  issue?: string;
  unsupportedPrintf?: boolean;
}

function noteShellParseIssue(state: ShellParseState | undefined, reason: string): void {
  if (state && !state.issue) state.issue = reason;
}

function printfPad(value: string, width: number, flags: string): string {
  if (value.length >= Math.abs(width)) return value;
  const pad = ' '.repeat(Math.abs(width) - value.length);
  return width < 0 || flags.includes('-') ? value + pad : pad + value;
}

function printfPass(
  format: string,
  args: string[],
  startIndex: number,
  state?: ShellParseState,
): { out: string; nextIndex: number } {
  let argIndex = startIndex;
  let out = '';
  let i = 0;
  const takeArg = (): string | undefined => (argIndex < args.length ? args[argIndex++]! : undefined);
  while (i < format.length) {
    if (format[i] !== '%') {
      out += format[i];
      i++;
      continue;
    }
    if (format[i + 1] === '%') {
      out += '%';
      i += 2;
      continue;
    }
    const spec = PRINTF_SPEC_RE.exec(format.slice(i));
    if (!spec) {
      // Unsupported or unanchored conversion (e.g. %c, positional specs, a
      // trailing %). Refuse to guess the output instead of skipping literal
      // text and matching a later conversion (#673 item 2 fail-closed).
      if (state) state.unsupportedPrintf = true;
      noteShellParseIssue(state, `unsupported printf conversion at offset ${i}`);
      return { out, nextIndex: argIndex };
    }
    i += spec[0].length;
    const flags = spec[1] ?? '';
    let width = 0;
    if (spec[2] === '*') {
      const raw = takeArg();
      width = raw === undefined ? 0 : Number.parseInt(raw, 10) || 0;
    } else if (spec[2]) {
      width = Number.parseInt(spec[2], 10);
    }
    let precision: number | undefined;
    if (spec[3] === '*') {
      const raw = takeArg();
      const parsed = raw === undefined ? Number.NaN : Number.parseInt(raw, 10);
      precision = Number.isFinite(parsed) ? parsed : undefined;
    } else if (spec[3]) {
      precision = Number.parseInt(spec[3], 10);
    }
    const raw = takeArg() ?? '';
    let value = spec[4] === 'b' ? decodeBashEscapes(raw, 'printfB') : raw;
    if (precision !== undefined && precision >= 0) value = value.slice(0, precision);
    out += printfPad(value, width, flags);
  }
  return { out, nextIndex: argIndex };
}

function printfOutput(words: string[], state?: ShellParseState): string {
  // Parse bash printf options before the format operand (#673 item 2 QA
  // P0-2): `--` ends options and the next word is the format (even a
  // leading-dash format); `-v` assigns to a shell variable and prints
  // nothing, but its later expansion is outside the reliably reconstructed
  // subset — mark it unsupported so the command fails closed. Unknown
  // options / a missing format operand cannot be reconstructed either.
  let wordIndex = 0;
  while (wordIndex < words.length) {
    const word = words[wordIndex]!;
    if (word === '--') {
      wordIndex++;
      break;
    }
    if (word === '-' || !word.startsWith('-')) break;
    if (state) state.unsupportedPrintf = true;
    if (word === '-v' || word.startsWith('-v')) {
      noteShellParseIssue(state, 'printf -v variable assignment cannot be reconstructed');
    } else {
      noteShellParseIssue(state, `unsupported printf option "${word}" cannot be reconstructed`);
    }
    return '';
  }
  if (wordIndex >= words.length) {
    if (state) state.unsupportedPrintf = true;
    noteShellParseIssue(state, 'printf missing format operand');
    return '';
  }
  const format = decodeShellEscapes(words[wordIndex] ?? '');
  const args = words.slice(wordIndex + 1);
  let argIndex = 0;
  let out = '';
  // Bash reuses the format string until every argument is consumed.
  for (;;) {
    const passStart = argIndex;
    const pass = printfPass(format, args, argIndex, state);
    out += pass.out;
    argIndex = pass.nextIndex;
    if (passStart !== argIndex && argIndex >= args.length) break;
    if (argIndex === passStart || state?.unsupportedPrintf) break;
  }
  // Bash command substitution drops NUL bytes from the captured output.
  return out.replace(/\0/g, '');
}

function findDollarParenEnd(text: string, start: number): number {
  let depth = 1;
  let j = start + 2;
  let quote: "'" | '"' | null = null;
  while (j < text.length) {
    const ch = text[j]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      j++;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\' && j + 1 < text.length) {
        j += 2;
        continue;
      }
      if (ch === '"') quote = null;
      j++;
      continue;
    }
    if (ch === '\\' && j + 1 < text.length) {
      j += 2;
      continue;
    }
    if (ch === '$' && text[j + 1] === "'") {
      j = findAnsiCQuoteEnd(text, j);
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      j++;
      continue;
    }
    if (ch === '`') {
      j = findBacktickEnd(text, j);
      if (j < 0) return -1;
      j++;
      continue;
    }
    if (ch === '(' || (ch === '$' && text[j + 1] === '(')) {
      depth++;
      j += ch === '$' ? 2 : 1;
      continue;
    }
    if (ch === ')') {
      depth--;
      if (depth === 0) return j;
    }
    j++;
  }
  return -1;
}

function findBacktickEnd(text: string, start: number): number {
  let j = start + 1;
  while (j < text.length) {
    if (text[j] === '\\' && j + 1 < text.length) {
      j += 2;
      continue;
    }
    if (text[j] === '`') return j;
    j++;
  }
  return -1;
}

// Split a command substitution body at top-level unquoted command separators
// (`;`, `&&`, `||`, `&`, `|`, newline) so each command's output can be
// reconstructed and concatenated. Quote spans, ANSI-C spans and backslash
// escapes stay intact.
function splitCommandSegments(text: string, state?: ShellParseState): string[] {
  const segments: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;
  let parenDepth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (quote === "'") {
      current += ch;
      if (ch === "'") quote = null;
      i++;
      continue;
    }
    if (quote === '"') {
      current += ch;
      if (ch === '\\' && i + 1 < text.length) {
        current += text[i + 1]!;
        i += 2;
        continue;
      }
      if (ch === '"') quote = null;
      i++;
      continue;
    }
    if (ch === '\\' && i + 1 < text.length) {
      current += ch + text[i + 1]!;
      i += 2;
      continue;
    }
    if (ch === '$' && text[i + 1] === "'") {
      const end = findAnsiCQuoteEnd(text, i);
      current += text.slice(i, end);
      i = end;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      i++;
      continue;
    }
    if (ch === '(') {
      parenDepth++;
      current += ch;
      i++;
      continue;
    }
    if (ch === ')' && parenDepth > 0) {
      parenDepth--;
      current += ch;
      i++;
      continue;
    }
    const isRedirectionAmp = ch === '&' && i > 0 && (text[i - 1] === '>' || text[i - 1] === '<');
    if (ch === '|' && text[i + 1] !== '|') {
      noteShellParseIssue(state, 'shell pipe inside command substitution cannot be reconstructed');
    }
    if (ch === '&' && !isRedirectionAmp && text[i + 1] !== '&') {
      noteShellParseIssue(state, 'background shell operator inside command substitution cannot be reconstructed');
    }
    if (
      parenDepth === 0 &&
      !isRedirectionAmp &&
      (ch === ';' || ch === '&' || ch === '|' || ch === '\n' || ch === '\r')
    ) {
      segments.push(current);
      current = '';
      const doubled = (ch === '&' && text[i + 1] === '&') || (ch === '|' && text[i + 1] === '|');
      i += doubled ? 2 : 1;
      continue;
    }
    current += ch;
    i++;
  }
  segments.push(current);
  return segments.map((segment) => segment.trim()).filter(Boolean);
}

// Reject a command-substitution segment whose unquoted text carries shell
// syntax outside the reliably parsed subset (redirection, subshell, dynamic
// expansion). Returning true marks the whole substitution unparsed so the
// caller can fail closed instead of guessing an output (#673 item 2).
function segmentNeedsFailClosed(segment: string, state?: ShellParseState): boolean {
  let quote: "'" | '"' | null = null;
  let i = 0;
  while (i < segment.length) {
    const ch = segment[i]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      i++;
      continue;
    }
    if (ch === '\\' && i + 1 < segment.length) {
      i += 2;
      continue;
    }
    if (quote === '"' && ch === '"') {
      quote = null;
      i++;
      continue;
    }
    if (quote === null && ch === '$' && segment[i + 1] === "'") {
      i = findAnsiCQuoteEnd(segment, i);
      continue;
    }
    if (quote === null && (ch === "'" || ch === '"')) {
      quote = ch;
      i++;
      continue;
    }
    if (quote === null && (ch === '(' || ch === ')' || ch === '<' || ch === '>')) {
      noteShellParseIssue(state, `shell syntax "${ch}" inside command substitution cannot be reconstructed`);
      return true;
    }
    if (ch === '`') {
      noteShellParseIssue(state, 'nested backtick expansion inside command substitution cannot be reconstructed');
      return true;
    }
    if ((quote === null || quote === '"') && ch === '$' && /[-A-Za-z0-9_{(@*#?$!]/.test(segment[i + 1] ?? '')) {
      noteShellParseIssue(state, 'parameter expansion inside command substitution cannot be reconstructed');
      return true;
    }
    i++;
  }
  return false;
}

function evaluateCommandSubstitution(body: string, keepUnknownBodies: boolean, state?: ShellParseState): string {
  const expanded = expandCommandSubstitutions(body, keepUnknownBodies, state);
  const segments = splitCommandSegments(expanded, state);
  const outputs: string[] = [];
  for (const segment of segments) {
    if (segmentNeedsFailClosed(segment, state)) continue;
    const words = splitShellWords(segment);
    const command = words[0]?.split('/').pop();
    if (command === 'echo') {
      outputs.push(echoOutput(words.slice(1)));
    } else if (command === 'printf') {
      outputs.push(printfOutput(words.slice(1), state));
    } else if (keepUnknownBodies) {
      // Non-echo substitutions keep their body (only the delimiters become
      // spaces) so `$(env) | grep HW_ACCESS_KEY` still exposes the env
      // command to the rule regexes.
      outputs.push(` ${segment} `);
    }
    if (command !== 'echo' && command !== 'printf') {
      const reason = /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0] ?? '')
        ? 'variable assignment prefix inside command substitution cannot be reconstructed'
        : `command "${words[0] ?? ''}" inside command substitution cannot be reconstructed`;
      noteShellParseIssue(state, reason);
    }
  }
  // Shell command substitution strips trailing NEWLINES only; leading and
  // trailing spaces are token boundaries and must survive so adjacent words
  // stay separated like the plain command (#673 item 2 QA finding).
  return outputs.join(' ').replace(/\n+$/, '');
}

// Expand command substitutions in text, quote-aware: only `echo`/`printf`
// bodies with static arguments are reconstructed (ANSI-C decoded first, then
// quote-aware word splitting); other bodies keep their inner text with
// delimiters as spaces (keepUnknownBodies=true) or emit nothing
// (shell-semantics empty output).
function expandCommandSubstitutions(text: string, keepUnknownBodies = true, state?: ShellParseState): string {
  const out: string[] = [];
  let i = 0;
  let quote: '"' | null = null;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '\\' && i + 1 < text.length) {
      out.push(ch, text[i + 1]!);
      i += 2;
      continue;
    }
    if (quote === null && ch === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== "'") j++;
      if (j < text.length) j++;
      out.push(text.slice(i, j));
      i = j;
      continue;
    }
    if (quote === null && ch === '$' && text[i + 1] === "'") {
      const j = findAnsiCQuoteEnd(text, i);
      out.push(text.slice(i, j));
      i = j;
      continue;
    }
    if (ch === '"') {
      quote = quote === null ? '"' : null;
      out.push(ch);
      i++;
      continue;
    }
    if (ch === '$' && text[i + 1] === '(') {
      const end = findDollarParenEnd(text, i);
      if (end >= 0) {
        out.push(evaluateCommandSubstitution(text.slice(i + 2, end), keepUnknownBodies, state));
        i = end + 1;
        continue;
      }
      noteShellParseIssue(state, 'unterminated command substitution');
      out.push(text.slice(i));
      break;
    }
    if (ch === '`') {
      const end = findBacktickEnd(text, i);
      if (end >= 0) {
        out.push(evaluateCommandSubstitution(text.slice(i + 1, end), keepUnknownBodies, state));
        i = end + 1;
        continue;
      }
      noteShellParseIssue(state, 'unterminated backtick substitution');
      out.push(text.slice(i));
      break;
    }
    out.push(ch);
    i++;
  }
  return out.join('');
}

// Shell expansion shadow: the shell executes an argv-equivalent form of the
// text, so a deny rule matched against the literal spelling must also see the
// normalized spelling. This is text normalization only — no shell is executed.
// Mirrors the hook twin's decode_ansi_c_spans / strip_shell_quotes semantics.
function collapseShellExpansions(text: string, keepUnknownBodies = true, state?: ShellParseState): string {
  return expandCommandSubstitutions(text.replace(/\\\n/g, ''), keepUnknownBodies, state)
    .replace(/\$\{IFS[^}]*\}/gi, ' ')
    .replace(/\$\{[A-Za-z_][A-Za-z0-9_]*:?-([^}]*)\}/g, '$1')
    .replace(/\$\{[A-Za-z_][A-Za-z0-9_]*\}/g, '')
    .replace(/\$[A-Za-z_][A-Za-z0-9_]*/g, '')
    .replace(/\$\(/g, ' ')
    .replace(/`/g, ' ')
    .replace(/[{}]/g, ' ')
    .replace(/[()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Rule-side quote stripping: folds quote-mangled tokens (`hcl"oud"` →
// `hcloud`) while keeping a standalone quote directly before whitespace
// (`--password=" docs`) so the catalog's placeholder/closing-quote exemptions
// still hold under the shadow parse.
function stripShellQuotesForRules(text: string): string {
  const continued = text.replace(/\\\n/g, '');
  let out = '';
  for (let i = 0; i < continued.length; i++) {
    const ch = continued[i]!;
    if (ch === '"' || ch === "'") {
      const before = continued[i - 1] ?? '';
      const after = continued[i + 1] ?? '';
      if ((/[A-Za-z0-9]/.test(before) || /[A-Za-z0-9]/.test(after)) && before !== '_' && after !== '_') continue;
      out += ch;
      continue;
    }
    if (ch === '\\' || ch === '$' || ch === '`') continue;
    out += ch;
  }
  return out;
}

function ruleTextCandidates(raw: string, includeShellShadows: boolean): string[] {
  const candidates: string[] = [];
  const add = (value: string): void => {
    if (value && !candidates.includes(value)) candidates.push(value);
  };
  add(raw);
  add(normalizeRuleText(raw));
  if (!includeShellShadows) return candidates;

  const continued = raw.replace(/\\\n/g, '');
  const decoded = decodeAnsiCSpans(continued);
  add(continued);
  add(decoded);
  add(normalizeRuleText(decoded));

  const stripped = stripShellQuotesForRules(decoded);
  add(stripped);
  add(normalizeRuleText(stripped));

  const expanded = stripShellQuotesForRules(collapseShellExpansions(continued));
  add(expanded);
  add(normalizeRuleText(expanded));

  // Shell-semantics shadow where non-echo/printf substitutions emit nothing:
  // command names (`true`, `:`, redirection-only, subshells) never enter the
  // argv word stream. Kept beside the body-preserving shadow so env-dump
  // detection still sees `$(env)`.
  const emptySubs = stripShellQuotesForRules(collapseShellExpansions(continued, false));
  add(emptySubs);
  add(normalizeRuleText(emptySubs));
  return candidates;
}

function candidatesForContext(context: EvaluationContext, field: string, raw: string): string[] {
  const cacheKey = `${field}:${raw}`;
  const cached = context.candidates.get(cacheKey);
  if (cached) return cached;
  const candidates = ruleTextCandidates(raw, context.command !== undefined);
  context.candidates.set(cacheKey, candidates);
  return candidates;
}

function conditionMatches(condition: RiskRuleCondition, context: EvaluationContext): boolean {
  const field = condition.field || 'text';
  const value = Object.hasOwn(context, field) ? context[field] : context.text;
  const raw = typeof value === 'string' ? value : '';
  const regex = new RegExp(condition.regex, 'ims');
  for (const candidate of candidatesForContext(context, field, raw)) {
    if (regex.test(candidate)) return true;
  }
  return false;
}

// Block-scoped rules (#1158 D4-21): a whole-text `none` guard cannot tell an
// explicit Deny in the SAME statement from one in a sibling statement, so a
// policy that grants Allow * AND carries a separate Deny * had its P0 deny
// demoted to the wildcard warn. A rule that opts in is evaluated against the
// text AND each brace-balanced block inside it (JSON statement objects and
// HCL `statement { … }` bodies); it matches when any scope satisfies the
// positive conditions and carries no `none` hit. Rules without the opt-in
// keep whole-text semantics (their `none` guards are intentionally global).
const BLOCK_SCOPE_MAX_BLOCKS = 64;

function collectBlocks(text: string, scopes: string[]): void {
  const stack: number[] = [];
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quote !== null) {
      if (escaped) escaped = false;
      else if (char === '\\' && quote === '"') escaped = true;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '{') {
      stack.push(index);
      continue;
    }
    if (char !== '}' || stack.length === 0) continue;
    const start = stack.pop()!;
    if (scopes.length > BLOCK_SCOPE_MAX_BLOCKS) return;
    scopes.push(text.slice(start, index + 1));
  }
}

function balancedBlockScopes(text: string): string[] {
  const scopes = [text];
  if (!text.includes('{')) return scopes;
  // Shell-transcribed policies arrive with `\"` escapes; the block grammar
  // reads quotes, so scan the quote-unescaped shadow too (the same spelling
  // normalization the condition matcher already applies).
  const normalized = normalizeRuleText(text);
  collectBlocks(text, scopes);
  if (normalized !== text) collectBlocks(normalized, scopes);
  return scopes;
}

function matchConditions(match: RiskRuleMatch, context: EvaluationContext): boolean {
  const all = match.all;
  const any = match.any;
  const none = match.none;
  if (Array.isArray(all) && !all.every((condition) => conditionMatches(condition, context))) {
    return false;
  }
  if (Array.isArray(any) && !any.some((condition) => conditionMatches(condition, context))) {
    return false;
  }
  if (Array.isArray(none) && none.some((condition) => conditionMatches(condition, context))) {
    return false;
  }
  return Array.isArray(all) || Array.isArray(any);
}

function ruleMatches(rule: RiskRule, context: EvaluationContext): boolean {
  const match = rule.match || {};
  if (match.scope !== 'block') return matchConditions(match, context);
  return balancedBlockScopes(context.text).some((scope) =>
    matchConditions(match, { ...context, text: scope, candidates: new Map<string, string[]>() }),
  );
}

function excerpt(text: unknown): string {
  const compact = redactEvidence(String(text).replace(/\s+/g, ' ').trim());
  if (compact.length <= 240) return compact;
  return `${compact.slice(0, 237)}...`;
}

// One-property read off unknown, validated before use: only a string path is
// reported as a finding source (falling back to the stage label otherwise).
function inputPath(input: unknown): string | undefined {
  if (input === null || typeof input !== 'object') return undefined;
  const path = (input as { path?: unknown }).path;
  return typeof path === 'string' ? path : undefined;
}

function evaluate(stage: string, inputs: unknown, options: RiskRuleOptions = {}): RiskEvaluation {
  const catalog = options.catalog || loadRiskRules(options);
  const items: unknown[] = Array.isArray(inputs) ? inputs : [inputs];
  const findings: RiskFinding[] = [];

  for (const input of items) {
    const context = evaluationContext(stage, input || {});
    for (const rule of catalog.rules) {
      if (!rule.stages.includes(stage)) continue;
      if (!ruleMatches(rule, context)) continue;
      findings.push({
        ruleId: rule.id,
        title: rule.title,
        category: rule.category,
        severity: rule.severity,
        message: rule.message,
        remediation: rule.remediation,
        source: inputPath(input) || stage,
        evidence: excerpt(context.text),
      });
    }
  }

  findings.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);
  const hasDeny = findings.some((finding) => finding.severity === 'deny');
  const hasWarn = findings.some((finding) => finding.severity === 'warn');
  return {
    decision: hasDeny ? 'deny' : hasWarn ? 'warn' : 'allow',
    findings,
  };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isNonEmptyContainer(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === 'object') return Object.keys(value).length > 0;
  return false;
}

// A risk check that could not inspect its input must never report "allow"
// (fail-open) — it reports deny with an `invalid` risk and a synthetic finding
// so the reason is visible through the tool response (#564).
function invalidRiskResult(stage: string, reason: string): RiskEvaluation {
  return {
    decision: 'deny',
    risk: 'invalid',
    findings: [
      {
        ruleId: 'invalid-input',
        title: 'Invalid input for risk check',
        category: 'invalid',
        severity: 'deny',
        message: reason,
        remediation: 'Provide a valid, non-empty input before re-running the check.',
        source: stage,
        evidence: '',
      },
    ],
  };
}

// A command carrying a shell substitution/expansion outside the reliably
// parsed subset (unknown command, assignment prefix, wrapper, redirection,
// subshell, pipe, unsupported printf conversion, dynamic variable inside a
// substitution) cannot be reconstructed safely. Such unparsed shell forms
// fail closed unconditionally with an explicit deny — independent of any
// risk-context whitelist — so no deny/warn rule family (cloud CLI, sandbox
// destructive/pipes, credential env vars, secret reads, encoded shells,
// hcloud secret-in-arg) can be bypassed by an opaque substitution (#673
// item 2).
//
// Maintainer-confirmed product policy (#673 item 2): the command execution
// surface is fail-closed for ALL unparsed shell forms, with NO harmless
// command exemption. Do not add an allowlist for read-only/likely-benign
// substitutions. User impact: ordinary commands that rely on command
// substitution — e.g. `git commit -m "$(cat msg.txt)"`, `echo $(date)`,
// `mkdir -p $(pwd)/build`, `cd $(git rev-parse --show-toplevel)`,
// `cat $(ls)`, `docker rm $(docker ps -aq)` — are denied and must be
// rewritten without command substitution (literal argv). Faithful
// reconstruction stays limited to the parseable subset (static echo/printf
// substitutions), which keeps plain-text equivalence.
//
// Scope notes (kept consistent with docs/issue-673):
// - Top-level shell parameter expansion OUTSIDE a command substitution
//   (`$VAR`, `${X:-default}`) is NOT part of this gate; it stays governed by
//   the existing shadow/rule matching.
// - Non-command tool payloads (Write/Edit content, JSON text) are not a
//   command execution surface and never reach this gate: hooks pass
//   failClosedUnparsedShell=false through ClassifyOptions.commandSurface.
//

function unparsedShellResult(command: string, reason: string, evaluation?: RiskEvaluation): RiskEvaluation {
  const synthetic: RiskFinding = {
    ruleId: 'hwc-command-obfuscated-shell-unparsed',
    title: 'Unparsed shell expansion in command',
    category: 'execution',
    severity: 'deny',
    message: `The command uses a shell expansion that cannot be reliably reconstructed (${reason}); it is denied fail-closed instead of being allowed.`,
    remediation:
      'Rewrite the command without command substitution, wrappers, redirections, subshells, dynamic variables, or unsupported printf conversions so the classifier can verify the literal argv.',
    source: 'command',
    evidence: excerpt(command),
  };
  const findings = [synthetic, ...(evaluation?.findings ?? [])].sort(
    (a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity],
  );
  return { decision: 'deny', risk: 'execution', findings };
}

export function evaluateCommandRisk(command: unknown, options: RiskRuleOptions = {}): RiskEvaluation {
  if (!isNonEmptyString(command)) {
    return invalidRiskResult('command', 'command must be a non-empty string.');
  }
  const parseState: ShellParseState = {};
  expandCommandSubstitutions(command.replace(/\\\n/g, ''), false, parseState);
  const evaluation = evaluate('command', { command }, options);
  if (!parseState.issue || options.failClosedUnparsedShell === false) return evaluation;
  return unparsedShellResult(command, parseState.issue, evaluation);
}

export function evaluateArtifacts(artifacts: unknown, options: RiskRuleOptions = {}): RiskEvaluation {
  if (!Array.isArray(artifacts) || artifacts.length === 0) {
    return invalidRiskResult('artifact', 'artifacts must be a non-empty array.');
  }
  for (const artifact of artifacts) {
    const content = artifactContent(artifact);
    if (content === undefined) continue;
    const reason = malformedJsonReason(content);
    if (reason) return invalidRiskResult('artifact', `artifact content is not valid JSON: ${reason}`);
  }
  return evaluate('artifact', artifacts, options);
}

export function evaluateDeployPlan(plan: unknown, options: RiskRuleOptions = {}): RiskEvaluation {
  const valid = isNonEmptyString(plan) || (plan != null && typeof plan === 'object' && isNonEmptyContainer(plan));
  if (!valid) {
    return invalidRiskResult('deploy_plan', 'plan must be a non-empty object, array, or string.');
  }
  if (typeof plan === 'string') {
    const reason = malformedJsonReason(plan);
    if (reason) return invalidRiskResult('deploy_plan', `deploy plan is not valid JSON: ${reason}`);
  }
  return evaluate('deploy_plan', { plan }, options);
}

export function mergeRiskDecision(base: RiskDecision, risk: RiskEvaluation): RiskDecision {
  if (!risk || !risk.findings?.length) return base;
  if (risk.decision === 'deny') {
    // findings was checked non-empty at the top of this function.
    const topFinding = risk.findings[0]!;
    // The remediation rides the reason so every deny face that prints only the
    // reason (Node hook permissionDecisionReason, MCP assertAllowed errors)
    // still surfaces the actionable fix — the same format the py hook twin
    // emits (message + " Remediation: " + remediation).
    const reason = topFinding.remediation
      ? `${topFinding.message} Remediation: ${topFinding.remediation}`
      : topFinding.message;
    return {
      ...base,
      decision: 'deny',
      risk: topFinding.category,
      reason,
      blockedByRiskRule: true,
      findings: risk.findings,
    };
  }
  return {
    ...base,
    warnings: [...(base.warnings || []), ...risk.findings],
  };
}
