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

// Quote-aware word split for a command substitution body: removes shell
// quoting and glues adjacent fragments (`E'CS'` → `ECS`), honoring backslash
// escapes. Text only — no shell is executed.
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
  return escape ? decodeShellEscapes(joined) : joined;
}

function printfOutput(words: string[]): string {
  const format = words[0] ?? '';
  const args = words.slice(1);
  let argIndex = 0;
  return decodeShellEscapes(format).replace(/%%|%[sb]/g, (match) => {
    if (match === '%%') return '%';
    const value = args[argIndex] ?? '';
    argIndex++;
    return match === '%b' ? decodeShellEscapes(value) : value;
  });
}

// Index just past a `$'…'` ANSI-C span that starts at `start` (the `$`); the
// span keeps backslash pairs intact and runs to its unescaped closing quote
// (or the end of the text when unterminated). Pure text — no shell involved.
function skipAnsiCSpan(text: string, start: number): number {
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
      j = skipAnsiCSpan(text, j);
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

// Inside a `$'…'` ANSI-C span, whitespace escapes (`\n`, `\t`, `\r`, `\v`,
// `\f`) decode to whitespace and word-split at the outer unquoted
// substitution; the shadow folds them to spaces before the shared decoder
// (which handles hex/octal/unicode) runs. A `\\` pair stays intact so `\\n`
// remains a literal backslash + n.
function foldAnsiCWhitespaceEscapes(text: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === '$' && text[i + 1] === "'") {
      const end = skipAnsiCSpan(text, i);
      const span = text.slice(i, end);
      const closed = span.endsWith("'");
      const inner = span.slice(2, closed ? -1 : undefined);
      let folded = '';
      let j = 0;
      while (j < inner.length) {
        const ch = inner[j]!;
        if (ch === '\\' && j + 1 < inner.length) {
          const esc = inner[j + 1]!;
          if (esc !== '\\' && 'ntrvf'.includes(esc)) folded += ' ';
          else folded += ch + esc;
          j += 2;
          continue;
        }
        folded += ch;
        j++;
      }
      out.push(`$'${folded}${closed ? "'" : ''}`);
      i = end;
      continue;
    }
    out.push(text[i]!);
    i++;
  }
  return out.join('');
}

// Split a substitution body into simple commands on top-level separators
// (`;`, `&&`, `||`, newline) outside quotes and nested substitutions so each
// segment's echo/printf output can be reconstructed and joined.
function splitCommandList(body: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;
  let depth = 0;
  let i = 0;
  while (i < body.length) {
    const ch = body[i]!;
    if (quote !== null) {
      current += ch;
      if (quote === '"' && ch === '\\' && i + 1 < body.length) {
        current += body[i + 1]!;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === '\\' && i + 1 < body.length) {
      current += ch + body[i + 1]!;
      i += 2;
      continue;
    }
    if (ch === '$' && body[i + 1] === "'") {
      const end = skipAnsiCSpan(body, i);
      current += body.slice(i, end);
      i = end;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      i++;
      continue;
    }
    if (ch === '`') {
      const end = findBacktickEnd(body, i);
      if (end >= 0) {
        current += body.slice(i, end + 1);
        i = end + 1;
        continue;
      }
    }
    if (ch === '(' || (ch === '$' && body[i + 1] === '(')) {
      depth++;
      current += ch === '$' ? '$(' : ch;
      i += ch === '$' ? 2 : 1;
      continue;
    }
    if (ch === ')' && depth > 0) {
      depth--;
      current += ch;
      i++;
      continue;
    }
    if (depth === 0 && (ch === ';' || ch === '\n' || ch === '\r')) {
      parts.push(current);
      current = '';
      i++;
      continue;
    }
    if (depth === 0 && (ch === '&' || ch === '|') && body[i + 1] === ch) {
      parts.push(current);
      current = '';
      i += 2;
      continue;
    }
    current += ch;
    i++;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}

function evaluateSimpleSubstitution(body: string): string {
  const expanded = expandCommandSubstitutions(body);
  const decoded = decodeAnsiCSpans(foldAnsiCWhitespaceEscapes(expanded));
  const words = splitShellWords(decoded);
  const command = words[0]?.split('/').pop();
  if (command === 'echo') return echoOutput(words.slice(1));
  if (command === 'printf') return printfOutput(words.slice(1));
  // Non-echo substitutions keep their body (only the delimiters become
  // spaces, like the old `$(`/backtick stripping) so `$(env) | grep
  // HW_ACCESS_KEY` still exposes the env command to the rule regexes.
  return ` ${expanded} `;
}

function evaluateCommandSubstitution(body: string): string {
  const outputs = splitCommandList(body)
    .map((segment) => evaluateSimpleSubstitution(segment))
    .filter((output) => output.trim().length > 0);
  return outputs.length > 0 ? outputs.join(' ') : ' ';
}

// Expand command substitutions in text, quote-aware: only `echo`/`printf`
// bodies are reconstructed (ANSI-C decoded first, then quote-aware word
// splitting); other bodies keep their inner text with delimiters as spaces.
function expandCommandSubstitutions(text: string): string {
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
      const end = skipAnsiCSpan(text, i);
      out.push(text.slice(i, end));
      i = end;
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
        out.push(evaluateCommandSubstitution(text.slice(i + 2, end)));
        i = end + 1;
        continue;
      }
    }
    if (ch === '`') {
      const end = findBacktickEnd(text, i);
      if (end >= 0) {
        out.push(evaluateCommandSubstitution(text.slice(i + 1, end)));
        i = end + 1;
        continue;
      }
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
function collapseShellExpansions(text: string): string {
  return expandCommandSubstitutions(text.replace(/\\\n/g, ''))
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
  const decoded = decodeAnsiCSpans(foldAnsiCWhitespaceEscapes(continued));
  add(continued);
  add(decoded);
  add(normalizeRuleText(decoded));

  const stripped = stripShellQuotesForRules(decoded);
  add(stripped);
  add(normalizeRuleText(stripped));

  const expanded = stripShellQuotesForRules(collapseShellExpansions(decoded));
  add(expanded);
  add(normalizeRuleText(expanded));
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

function ruleMatches(rule: RiskRule, context: EvaluationContext): boolean {
  const match = rule.match || {};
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

// JSON-looking text that cannot parse (raw or with escaped-quote folding) is
// malformed input, not a clean artifact/plan — it must not fall through to
// "allow". Legitimate prose/YAML/HCL that does not start with a JSON opener
// stays untouched.
function isMalformedJsonDocument(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return false;
  for (const candidate of [trimmed, normalizeRuleText(trimmed)]) {
    try {
      JSON.parse(candidate);
      return false;
    } catch {
      // try the next spelling
    }
  }
  return true;
}

function containsMalformedJson(value: unknown, seen = new Set<unknown>()): boolean {
  if (typeof value === 'string') return isMalformedJsonDocument(value);
  if (value === null || typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) return value.some((item) => containsMalformedJson(item, seen));
  return Object.values(value as Record<string, unknown>).some((item) => containsMalformedJson(item, seen));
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

export function evaluateCommandRisk(command: unknown, options: RiskRuleOptions = {}): RiskEvaluation {
  if (!isNonEmptyString(command)) {
    return invalidRiskResult('command', 'command must be a non-empty string.');
  }
  return evaluate('command', { command }, options);
}

export function evaluateArtifacts(artifacts: unknown, options: RiskRuleOptions = {}): RiskEvaluation {
  if (!Array.isArray(artifacts) || artifacts.length === 0) {
    return invalidRiskResult('artifact', 'artifacts must be a non-empty array.');
  }
  for (const item of artifacts) {
    const record = asRecord(item);
    if (isMalformedJsonDocument(record.content) || (typeof item === 'string' && isMalformedJsonDocument(item))) {
      return invalidRiskResult('artifact', 'artifact content contains malformed JSON.');
    }
  }
  return evaluate('artifact', artifacts, options);
}

export function evaluateDeployPlan(plan: unknown, options: RiskRuleOptions = {}): RiskEvaluation {
  const valid = isNonEmptyString(plan) || (plan != null && typeof plan === 'object' && isNonEmptyContainer(plan));
  if (!valid) {
    return invalidRiskResult('deploy_plan', 'plan must be a non-empty object, array, or string.');
  }
  if (isMalformedJsonDocument(plan) || (plan != null && typeof plan === 'object' && containsMalformedJson(plan))) {
    return invalidRiskResult('deploy_plan', 'plan contains malformed JSON.');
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
