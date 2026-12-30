import { readFileSync } from 'node:fs';

import { stripShellQuotes } from './shell-text.ts';

// Only the pattern-array fields this module reads are modeled. Extra keys in
// policy.json are intentionally not surfaced through the type.
export interface Policy {
  secretKeyNamePatterns: string[];
  // Category subsets of the key vocabulary: exact names avoid embedded
  // substring matching (a standalone token key never matches tokenizer),
  // blob keys redact to end-of-line, xml tags carry tag-shaped values, and
  // boundary names require a word boundary in string key=value matching.
  exactSecretKeyNamePatterns: string[];
  blobSecretKeyNamePatterns: string[];
  xmlSecretTagPatterns: string[];
  boundarySecretKeyNamePatterns: string[];
  credentialFilePatterns: string[];
  protectedPayloadPathMarkers: string[];
  blockedConfigureSubcommands: string[];
  blockedSecretOperations: string[];
  blockedSecretCliPatterns: string[];
  blockedApprovalCliPatterns: string[];
  blockedAccountSwitchCliPatterns: string[];
  blockedGatedCliPatterns: string[];
  writeOperationPrefixes: string[];
  readOperationPrefixes: string[];
  readOperationExceptions: string[];
}

export interface ClassifyOptions {
  policy?: Policy;
  allowWrites?: boolean;
  allowCredentialRead?: boolean;
  rawCommand?: string;
  skipRiskRules?: boolean;
  _segmentDepth?: number;
  _narrowRouted?: boolean;
  // Whether the classified text is a COMMAND EXECUTION SURFACE (a shell
  // command or hcloud command args). Defaults to true: direct callers of
  // classifyTextCommand classify commands. The PreToolUse hooks pass false
  // for non-command tool payloads (Write/Edit content, JSON text) so the
  // unparsed-shell fail-closed gate applies only where a shell could execute
  // (#673 item 2).
  commandSurface?: boolean;
}

// An absent field normalizes to [] (older policies). A field that is present
// but not an array throws: the pre-migration module crashed on first use of a
// malformed policy, and silently emptying e.g. writeOperationPrefixes would
// reclassify write commands as safe — the enforcement layer must fail closed.
function toStringArray(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new TypeError(`safety policy field "${field}" must be an array of strings`);
  }
  return value.filter((item): item is string => typeof item === 'string');
}

export function loadPolicy(path: string): Policy {
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TypeError('safety policy must be a JSON object');
  }
  const raw = parsed as Record<string, unknown>;
  const writeOperationPrefixes = toStringArray(raw.writeOperationPrefixes, 'writeOperationPrefixes');
  // An EMPTIED write list reclassifies write commands as safe — the exact
  // fail-open the non-array throw above exists to prevent, one shape over
  // (the absent field still normalizes to [] for older policies; only a
  // present-but-empty or all-non-string list throws). Interrogate round 2:
  // this closes the last py/TS disagreement on the degraded surface — the
  // py hook denies fail-closed when its write vocabulary is unavailable, and
  // the TS side now fails LOUD at load (module-load throw → the .mjs hook's
  // fail-closed deny, the MCP server's refuse-to-boot) instead of silently
  // classifying with no write vocabulary.
  if (raw.writeOperationPrefixes !== undefined && writeOperationPrefixes.length === 0) {
    throw new TypeError('safety policy field "writeOperationPrefixes" must not be empty');
  }
  const protectedPayloadPathMarkers = toStringArray(raw.protectedPayloadPathMarkers, 'protectedPayloadPathMarkers');
  // Same emptied-list doctrine as writeOperationPrefixes: a present-but-empty
  // marker list silently disarms the payload path-write gate, so it fails
  // LOUD at load. The py twin has no load-time throw (its load_policy catches
  // everything) and normalizes the degraded shape to an unset gate — the
  // recorded py fail-open posture for a hand-corrupted policy file, the same
  // divergence class the write vocabulary carries (the .mjs face is the
  // fail-closed one).
  if (raw.protectedPayloadPathMarkers !== undefined && protectedPayloadPathMarkers.length === 0) {
    throw new TypeError('safety policy field "protectedPayloadPathMarkers" must not be empty');
  }
  return {
    secretKeyNamePatterns: toStringArray(raw.secretKeyNamePatterns, 'secretKeyNamePatterns'),
    exactSecretKeyNamePatterns: toStringArray(raw.exactSecretKeyNamePatterns, 'exactSecretKeyNamePatterns'),
    blobSecretKeyNamePatterns: toStringArray(raw.blobSecretKeyNamePatterns, 'blobSecretKeyNamePatterns'),
    xmlSecretTagPatterns: toStringArray(raw.xmlSecretTagPatterns, 'xmlSecretTagPatterns'),
    boundarySecretKeyNamePatterns: toStringArray(raw.boundarySecretKeyNamePatterns, 'boundarySecretKeyNamePatterns'),
    credentialFilePatterns: toStringArray(raw.credentialFilePatterns, 'credentialFilePatterns'),
    protectedPayloadPathMarkers,
    blockedConfigureSubcommands: toStringArray(raw.blockedConfigureSubcommands, 'blockedConfigureSubcommands'),
    blockedSecretOperations: toStringArray(raw.blockedSecretOperations, 'blockedSecretOperations'),
    blockedSecretCliPatterns: toStringArray(raw.blockedSecretCliPatterns, 'blockedSecretCliPatterns'),
    blockedApprovalCliPatterns: toStringArray(raw.blockedApprovalCliPatterns, 'blockedApprovalCliPatterns'),
    blockedAccountSwitchCliPatterns: toStringArray(
      raw.blockedAccountSwitchCliPatterns,
      'blockedAccountSwitchCliPatterns',
    ),
    blockedGatedCliPatterns: toStringArray(raw.blockedGatedCliPatterns, 'blockedGatedCliPatterns'),
    writeOperationPrefixes,
    readOperationPrefixes: toStringArray(raw.readOperationPrefixes, 'readOperationPrefixes'),
    readOperationExceptions: toStringArray(raw.readOperationExceptions, 'readOperationExceptions'),
  };
}

// Pattern application shared by the redaction walk, the credential-file
// gates, and the operation-prefix classifiers: policy.json patterns compile
// case-insensitively, one spelling everywhere.
export function regexFrom(pattern: string): RegExp {
  return new RegExp(pattern, 'i');
}

export function matchesAny(value: string, patterns: string[]): boolean {
  return patterns.some((pattern) => regexFrom(pattern).test(value));
}

export function hasWritePrefix(operation: string, policy: Policy): boolean {
  // Both the raw token and its quote-stripped shadow: a mid-token quote
  // (`Cre'ateServers`) builds the canonical argv while hiding the prefix
  // from the raw form.
  const candidates = [String(operation), stripShellQuotes(String(operation))];
  return candidates.some((normalized) =>
    policy.writeOperationPrefixes.some((prefix) => new RegExp(`(^|[A-Za-z0-9])${prefix}`, 'i').test(normalized)),
  );
}

export function hasReadPrefix(operation: string, policy: Policy): boolean {
  const candidates = [String(operation), stripShellQuotes(String(operation))];
  // The exact-name exception arm (readOperationExceptions): the substring
  // write vocabulary misreads query-result operations whose names lead with
  // a write word (DDM MigrateResults, DATAARTSSTUDIO ImportResult — both
  // "Query the results of X" in their API docs, 2026-11-06 loop round 2
  // corpus scan). Round 3 generalized the arm to a Result(s)-suffix regex;
  // the corpus killed it with five real writes ending in Result(s). Round 4
  // generalization killed AGAIN: Download/Recognize/Collect/Check prefixes
  // freed 112 POST + 4 PUT operations (SMS CollectLog, DRS
  // CollectDbObjectsAsync, RDS CheckInstanceForUpgrade=PUT, ...). The corpus
  // scan is the authority — the arm is an EXACT list, nothing shape-based.
  return candidates.some(
    (normalized) =>
      policy.readOperationPrefixes.some((prefix) => new RegExp(`^${prefix}`, 'i').test(normalized)) ||
      policy.readOperationExceptions.some((exception) => exception.toLowerCase() === normalized.toLowerCase()),
  );
}
