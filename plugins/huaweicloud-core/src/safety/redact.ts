import { DEFAULT_POLICY, type Policy } from './default-policy.ts';
import { regexFrom } from './policy.ts';

// Every key-name vocabulary entry is owned by policy.json. This module only
// compiles those patterns into the matching regexes the redaction paths share,
// so adding a key name is a data edit rather than a new hand-written regex.
interface KeyPattern {
  re: RegExp;
  allowSuffix: boolean;
}

interface CompiledRedactor {
  exactKeyPatterns: KeyPattern[];
  embeddedKeyPatterns: RegExp[];
  keyValueRe: RegExp | null;
  spaceFlagValueRe: RegExp | null;
  spaceFlagRe: RegExp | null;
  boundaryRe: RegExp | null;
  blobRe: RegExp | null;
  xmlRe: RegExp | null;
}

const redactors = new WeakMap<Policy, CompiledRedactor>();

// One template for every key+separator shape: backslashes around the key/
// value are tolerated because shell-transcribed commands and nested JSON
// carry `\"key\":\"…\"` spellings.
const KEY_VALUE_SEPARATOR = String.raw`\\*["']?\s*[:=]\s*[\\"']*\s*`;
const QUOTED_VALUE = String.raw`("[^"]*"|'[^']*'|[^\s,;]+)`;

function unique(patterns: string[]): string[] {
  return [...new Set(patterns.filter((pattern) => pattern.length > 0))];
}

function compile(policy: Policy): CompiledRedactor {
  const cached = redactors.get(policy);
  if (cached) return cached;

  const boundary = unique(policy.boundarySecretKeyNamePatterns);
  const boundarySet = new Set(boundary);
  const exactOnly = unique([...policy.exactSecretKeyNamePatterns, ...boundary]);
  const exactSet = new Set(exactOnly);
  const vocabulary = unique([...policy.secretKeyNamePatterns, ...policy.blobSecretKeyNamePatterns, ...exactOnly]);
  // Longest patterns first so a compound key name wins over its shorter suffix.
  const ordered = [...vocabulary].sort((left, right) => right.length - left.length);

  const exactKeyPatterns: KeyPattern[] = [...exactSet].map((pattern) => ({
    re: regexFrom(`^(?:${pattern})$`),
    // Short standalone names stay strict (suffix matching would match words
    // like 'task' or 'risk'); multi-character names tolerate flag prefixes.
    allowSuffix: pattern.length >= 3,
  }));
  const embeddedKeyPatterns = ordered
    .filter((pattern) => !exactSet.has(pattern))
    .map((pattern) => regexFrom(`(?:${pattern})`));

  const keyValueAlt = ordered.filter((pattern) => !boundarySet.has(pattern)).join('|');
  const keyValueRe = keyValueAlt ? new RegExp(`((?:${keyValueAlt})${KEY_VALUE_SEPARATOR})${QUOTED_VALUE}`, 'gi') : null;
  // Space-separated CLI flags (`--adminPass Secret123`, including dotted
  // prefixes like `--server.1.adminPass Secret`) are only redacted for explicit
  // `--` flags and never swallow a following flag (a `--` next token stays
  // readable, and operation names containing a secret keyword stay intact).
  const spaceFlagValueRe = keyValueAlt
    ? new RegExp(`(--(?:[\\w-]+\\.)*(?:${keyValueAlt})\\s+)(?!-)(?:"[^"]*"|'[^']*'|[^\\s,;]+)`, 'gi')
    : null;
  const spaceFlagRe = keyValueAlt ? new RegExp(`^--(?:[\\w-]+\\.)*(?:${keyValueAlt})$`, 'i') : null;
  const boundaryAlt = boundary.join('|');
  const boundaryRe = boundaryAlt
    ? new RegExp(String.raw`\b(["']?(?:${boundaryAlt})\\*["']?\s*[:=]\s*[\\"']*\s*)${QUOTED_VALUE}`, 'gi')
    : null;
  const blobAlt = unique(policy.blobSecretKeyNamePatterns).join('|');
  const blobRe = blobAlt ? new RegExp(String.raw`(["']?(?:${blobAlt})["']?\s*[:=]\s*).*`, 'gi') : null;
  const xmlAlt = unique(policy.xmlSecretTagPatterns).join('|');
  const xmlRe = xmlAlt ? new RegExp(String.raw`<(${xmlAlt})>[^<]*</\1>`, 'gi') : null;

  const compiled: CompiledRedactor = {
    exactKeyPatterns,
    embeddedKeyPatterns,
    keyValueRe,
    spaceFlagValueRe,
    spaceFlagRe,
    boundaryRe,
    blobRe,
    xmlRe,
  };
  redactors.set(policy, compiled);
  return compiled;
}

function normalizeKeyName(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function isSecretKeyName(key: unknown, policy: Policy = DEFAULT_POLICY): boolean {
  const rawKey = String(key);
  const normalized = normalizeKeyName(rawKey);
  const { exactKeyPatterns, embeddedKeyPatterns } = compile(policy);
  for (const pattern of embeddedKeyPatterns) {
    if (pattern.test(rawKey) || pattern.test(normalized)) return true;
  }
  for (const pattern of exactKeyPatterns) {
    if (pattern.re.test(rawKey) || pattern.re.test(normalized)) return true;
    if (pattern.allowSuffix) {
      for (let index = 1; index < normalized.length; index += 1) {
        if (pattern.re.test(normalized.slice(index))) return true;
      }
    }
  }
  return false;
}

function redactString(text: unknown, policy: Policy = DEFAULT_POLICY): string {
  const { blobRe, keyValueRe, spaceFlagValueRe, xmlRe, boundaryRe } = compile(policy);
  let result = String(text);
  // Opaque blob keys carry base64/scripts that may embed credentials; redact
  // the entire value to end-of-line, including auth-style header values.
  if (blobRe) result = result.replace(blobRe, '$1<redacted>');
  if (keyValueRe) result = result.replace(keyValueRe, '$1<redacted>');
  if (spaceFlagValueRe) result = result.replace(spaceFlagValueRe, '$1<redacted>');
  // XML settings shapes use tags instead of `:`/`=` separators; the tag name
  // is backreferenced so a mismatched close tag is not half-redacted.
  if (xmlRe) result = result.replace(xmlRe, '<$1><redacted></$1>');
  if (boundaryRe) result = result.replace(boundaryRe, '$1<redacted>');
  return result;
}

// Overload parameter names are documentation only; the implementation below
// carries the real, used parameters.
export function redactSecrets(value: string, policy?: Policy): string;
export function redactSecrets(value: unknown, policy?: Policy): unknown;
export function redactSecrets(value: unknown, policy: Policy = DEFAULT_POLICY): unknown {
  if (Array.isArray(value)) {
    const { spaceFlagRe } = compile(policy);
    const items: unknown[] = value;
    const out: unknown[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const next = items[i + 1];
      if (
        spaceFlagRe &&
        typeof item === 'string' &&
        spaceFlagRe.test(item) &&
        typeof next === 'string' &&
        !next.startsWith('-')
      ) {
        out.push(redactString(item), '<redacted>');
        i += 1;
        continue;
      }
      out.push(redactSecrets(item, policy));
    }
    return out;
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, val]) => [
        key,
        isSecretKeyName(key, policy) ? '<redacted>' : redactSecrets(val, policy),
      ]),
    );
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (parsed !== null && typeof parsed === 'object') {
          const redacted = redactSecrets(parsed, policy);
          // Only take the serialized round-trip when a key actually changed:
          // for non-sensitive JSON it would otherwise reformat the text and
          // lose precision on large integers.
          if (JSON.stringify(redacted) !== JSON.stringify(parsed)) return JSON.stringify(redacted);
        }
      } catch {
        // Not valid JSON — fall back to the regex redaction path.
      }
    }
    return redactString(value, policy);
  }
  return value;
}

// The string-level evidence redaction entry (risk-rule-engine's excerpt and
// any future evidence face): one vocabulary and one JSON-aware string path.
export function redactEvidenceText(text: unknown): string {
  return redactSecrets(String(text));
}
