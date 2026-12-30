import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import {
  classifyHcloudArgs,
  classifyTextCommand,
  deriveSecretOperationAlternation,
  loadPolicy,
  redactSecrets,
} from '../plugins/huaweicloud-core/src/safety-policy.ts';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

test('loadPolicy fails closed on a malformed policy file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hwc-policy-'));
  try {
    const write = (content: string) => writeFileSync(join(dir, 'policy.json'), content);
    const expectThrow = (content: string, fragment: string) => {
      write(content);
      assert.throws(() => loadPolicy(join(dir, 'policy.json')), /TypeError/, fragment);
    };
    expectThrow('[]', 'array root');
    expectThrow('null', 'null root');
    expectThrow('{"writeOperationPrefixes": "list-vpcs"}', 'non-array field');
    expectThrow('{"secretKeyNamePatterns": null}', 'null field');
    // Interrogate round 2: an EMPTIED write list reclassifies write commands
    // as safe — the exact fail-open the non-array throw prevents, one shape
    // over. Present-but-empty throws (an all-non-string list filters to
    // empty and throws the same way); the absent field still normalizes to
    // [] for older policies (asserted in the accept test below). A [""] list
    // stays legal: the entry is a string, survives the filter, and the
    // empty-branch regex matches everything — deny-all-writes, fail-closed.
    expectThrow('{"writeOperationPrefixes": []}', 'emptied write list');
    expectThrow('{"writeOperationPrefixes": [null, 1]}', 'all-non-string write list');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loadPolicy accepts absent fields and the shipped policy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hwc-policy-'));
  try {
    writeFileSync(join(dir, 'policy.json'), '{"writeOperationPrefixes": ["List"]}');
    const partial = loadPolicy(join(dir, 'policy.json'));
    assert.deepEqual(partial.writeOperationPrefixes, ['List']);
    assert.deepEqual(partial.secretKeyNamePatterns, []);
    // The absent write field stays the older-policy compat shape ([]), the
    // empty-present one does not (throws above).
    writeFileSync(join(dir, 'policy.json'), '{"readOperationPrefixes": ["List"]}');
    const absentWrite = loadPolicy(join(dir, 'policy.json'));
    assert.deepEqual(absentWrite.writeOperationPrefixes, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const shipped = loadPolicy();
  assert.ok(shipped.writeOperationPrefixes.length > 0, 'shipped policy keeps write prefixes');
});

test('redactSecrets removes credential-shaped values recursively', () => {
  const redacted = redactSecrets({
    profile: 'dev',
    access_key: 'example-access-key',
    nested: {
      secretAccessKey: 'example-secret-key',
      normal: 'visible',
    },
  }) as {
    profile: string;
    access_key: string;
    nested: { secretAccessKey: string; normal: string };
  };
  assert.equal(redacted.profile, 'dev');
  assert.equal(redacted.access_key, '<redacted>');
  assert.equal(redacted.nested.secretAccessKey, '<redacted>');
  assert.equal(redacted.nested.normal, 'visible');
});

test('redactSecrets redacts adminPass and password fields', () => {
  const redacted = redactSecrets({
    '--server.adminPass': 'MySecret123!',
    password: 'hunter2',
    normal_field: 'keep',
  }) as { '--server.adminPass': string; password: string; normal_field: string };
  assert.equal(redacted['--server.adminPass'], '<redacted>');
  assert.equal(redacted.password, '<redacted>');
  assert.equal(redacted.normal_field, 'keep');
});

test('redactSecrets handles array values', () => {
  const redacted = redactSecrets([
    { name: 'prod', secret_key: 'sk-xxx' },
    { name: 'dev', normal: 'value' },
  ]) as { name: string; secret_key: string; normal: string }[];
  assert.equal(redacted[0].secret_key, '<redacted>');
  assert.equal(redacted[1].normal, 'value');
});

test('redactSecrets handles string values with key=value patterns', () => {
  const out = redactSecrets('AK=HPUAI12345\nSK=abcdef\nnormal output');
  assert.match(out, /<redacted>/);
  assert.match(out, /normal output/);
  assert.doesNotMatch(out, /HPUAI12345/);
});

test('redactSecrets redacts bare token= values (#726 D4-27)', () => {
  const out = redactSecrets('token=TokenValueABCDEF123456');
  assert.equal(out, 'token=<redacted>');
  assert.doesNotMatch(out, /TokenValueABCDEF123456/);
  // Long secret-token keys still redact (no regression, longest-match first).
  assert.equal(redactSecrets('security_token=stABC123'), 'security_token=<redacted>');
  assert.equal(redactSecrets('x_auth_token=xatABC123'), 'x_auth_token=<redacted>');
  // Other secret keywords keep working alongside bare token.
  assert.equal(
    redactSecrets('token=t1\npassword=pw1\nadminPass=ap1\naccess_key=ak1'),
    'token=<redacted>\npassword=<redacted>\nadminPass=<redacted>\naccess_key=<redacted>',
  );
  // Non-secret tokens (e.g. tokenize=) must NOT be redacted — the '=' boundary
  // ensures 'token' is followed by '=' directly, not by 'ize'.
  assert.equal(redactSecrets('tokenize=abc\ntokenizer=xyz'), 'tokenize=abc\ntokenizer=xyz');
});

test('redactSecrets redacts admin-pass / admin_pass / adminPass variants (#726 D4-27 v2)', () => {
  // String path: redactString regex now uses admin[_-]?pass to cover all three
  // shapes (camelCase / hyphen / underscore) under the /i flag.
  assert.equal(redactSecrets('adminPass=Secret123!'), 'adminPass=<redacted>');
  assert.equal(redactSecrets('admin-pass=Secret123!'), 'admin-pass=<redacted>');
  assert.equal(redactSecrets('admin_pass=Secret123!'), 'admin_pass=<redacted>');
  assert.equal(redactSecrets('ADMIN-PASS=Secret123!'), 'ADMIN-PASS=<redacted>');
  assert.equal(redactSecrets('Admin_Pass=Secret123!'), 'Admin_Pass=<redacted>');
  // admin-password also redacts (password keyword catches it) — regression guard.
  assert.equal(redactSecrets('admin-password=Secret123!'), 'admin-password=<redacted>');
  // Object key path: isSecretKeyName normalizes separators, so all variants
  // are already secret-classified — regression guard.
  const obj = redactSecrets({
    adminPass: 'v1',
    'admin-pass': 'v2',
    admin_pass: 'v3',
  }) as { adminPass: string; 'admin-pass': string; admin_pass: string };
  assert.equal(obj.adminPass, '<redacted>');
  assert.equal(obj['admin-pass'], '<redacted>');
  assert.equal(obj.admin_pass, '<redacted>');
});

// AX N-R4.1: DEW's plaintext secret parameter and the DevBridge API key
// joined the secret vocabulary — both crossed every evidence surface raw.
test('redactSecrets covers secret_text and api_key (N-R4.1)', () => {
  assert.equal(redactSecrets('--secret.secret_text=PlainTextSecret123'), '--secret.secret_text=<redacted>');
  assert.equal(redactSecrets('--api_key=devbridge_abc123'), '--api_key=<redacted>');
  assert.equal(redactSecrets('--apiKey=devbridge_abc123'), '--apiKey=<redacted>');
  // Object-keyed values (approval args, tool payloads) take the same path.
  const obj = redactSecrets({
    api_key: 'devbridge_abc123',
    secret_text: 'PlainTextSecret123',
    password: 'hunter2',
  }) as { api_key: string; secret_text: string; password: string };
  assert.equal(obj.api_key, '<redacted>');
  assert.equal(obj.secret_text, '<redacted>');
  assert.equal(obj.password, '<redacted>');
});

// AX N-R4.1: XML settings shapes carry no key=value separator; the evidence
// excerpt used to echo the password verbatim.
test('redactSecrets redacts XML password elements (N-R4.1)', () => {
  const out = redactSecrets('<password>FakePassw0rd!xyz</password>');
  assert.equal(out, '<password><redacted></password>');
  assert.doesNotMatch(out, /FakePassw0rd/);
  assert.equal(redactSecrets('<passwd>abc123</passwd>'), '<passwd><redacted></passwd>');
});

// Shell-transcribed JSON (escaped quotes) must redact too — the backslash
// between the key and its quote used to defeat the key-value pattern.
test('redactSecrets folds escaped-quote key shapes (N-R4.1)', () => {
  const out = redactSecrets('{\\"db_password\\":\\"SuperSecret123\\"}');
  assert.doesNotMatch(out, /SuperSecret123/);
  assert.match(out, /<redacted>/);
});

test('redactSecrets never touches conversation-safe secret:// refs', () => {
  assert.equal(redactSecrets('--secret-ref=secret://user/hw-sk'), '--secret-ref=secret://user/hw-sk');
  assert.equal(redactSecrets('secret://user/hw-sk'), 'secret://user/hw-sk');
});

test('redactSecrets masks opaque blob keys (user_data / metadata / private_key) entirely', () => {
  const redacted = redactSecrets([
    'ECS',
    'CreateServers',
    '--server.user_data=ZXhwb3J0IEFQUF9TRUNSRVQ9czNjcjN0',
    '--server.user_data=echo TOKEN=abc123 >> /etc/x',
    '--server.metadata.db_password=secret123',
    '--keypair.private_key=-----BEGIN RSA PRIVATE KEY-----',
  ]) as string[];
  for (const arg of redacted) {
    assert.doesNotMatch(arg, /SECRET|TOKEN|abc123|secret123|RSA|PRIVATE/);
  }
  assert.match(redacted[2], /user_data=<redacted>/);
  assert.match(redacted[3], /user_data=<redacted>/);
  assert.match(redacted[4], /metadata.db_password=<redacted>/);
  assert.match(redacted[5], /private_key=<redacted>/);
});

test('redactSecrets JSON string path reuses object redaction and falls back to regex', async () => {
  const { redactEvidenceText } = await import('../plugins/huaweicloud-core/src/safety/redact.ts');
  // JSON.parse decodes unicode-escaped keys before key-name matching.
  assert.equal(
    redactSecrets('{"pass\\u0077ord":"Secret123","note":"keep"}'),
    '{"password":"<redacted>","note":"keep"}',
  );
  // Arrays and nested objects go through the recursive object path and
  // serialize back to compact JSON.
  assert.equal(
    redactSecrets('[{"password":"p1","nested":{"token":"t1","normal":"v"}}]'),
    '[{"password":"<redacted>","nested":{"token":"<redacted>","normal":"v"}}]',
  );
  // Invalid JSON falls back to the regex path.
  const broken = redactSecrets('{ "password": "Secret123", not-json }');
  assert.doesNotMatch(broken, /Secret123/);
  assert.match(broken, /<redacted>/);
  // The evidence entry shares the same JSON-aware string path.
  assert.equal(redactEvidenceText('{"pass\\u0077ord":"Secret123"}'), '{"password":"<redacted>"}');
});

test('redactSecrets derives its key vocabulary from the supplied policy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hwc-policy-'));
  try {
    writeFileSync(
      join(dir, 'policy.json'),
      JSON.stringify({
        secretKeyNamePatterns: ['widget'],
        exactSecretKeyNamePatterns: [],
        blobSecretKeyNamePatterns: [],
        xmlSecretTagPatterns: [],
        boundarySecretKeyNamePatterns: [],
      }),
    );
    const policy = loadPolicy(join(dir, 'policy.json'));
    // A policy pattern no hardcoded regex knows still redacts both formats.
    assert.equal(redactSecrets('widget: value-1', policy), 'widget: <redacted>');
    assert.equal(redactSecrets('--widget=value-2', policy), '--widget=<redacted>');
    const obj = redactSecrets({ widget: 'value-3', normal: 'keep' }, policy) as {
      widget: string;
      normal: string;
    };
    assert.equal(obj.widget, '<redacted>');
    assert.equal(obj.normal, 'keep');
    // Unrelated keys stay untouched.
    assert.equal(redactSecrets('note: keep', policy), 'note: keep');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('policy extension fields default to empty arrays for older policy files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hwc-policy-'));
  try {
    writeFileSync(join(dir, 'policy.json'), '{"secretKeyNamePatterns": ["token"]}');
    const partial = loadPolicy(join(dir, 'policy.json')) as unknown as Record<string, unknown>;
    assert.deepEqual(partial.exactSecretKeyNamePatterns, []);
    assert.deepEqual(partial.blobSecretKeyNamePatterns, []);
    assert.deepEqual(partial.xmlSecretTagPatterns, []);
    assert.deepEqual(partial.boundarySecretKeyNamePatterns, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('redactSecrets covers v2 key variants (pwd / adminPass / input_value) on object and XML paths', () => {
  const obj = redactSecrets({ pwd: 'pw', adminPass: 'ap', input_value: 'iv', normal: 'keep' }) as {
    pwd: string;
    adminPass: string;
    input_value: string;
    normal: string;
  };
  assert.equal(obj.pwd, '<redacted>');
  assert.equal(obj.adminPass, '<redacted>');
  assert.equal(obj.input_value, '<redacted>');
  assert.equal(obj.normal, 'keep');
  assert.equal(redactSecrets('<pwd>abc123</pwd>'), '<pwd><redacted></pwd>');
  assert.equal(redactSecrets('<password>abc123</password>'), '<password><redacted></password>');
  assert.equal(redactSecrets('<password>abc123</passwd>'), '<password>abc123</passwd>');
});

test('redactSecrets keeps auth-header multi-word redaction, AK/SK boundaries, and secret:// refs', () => {
  assert.equal(redactSecrets('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig'), 'Authorization: <redacted>');
  const quotedAk = redactSecrets('pydinct error near {"AK":"AKIAXXXX","SK":"seCrEt"} trailing');
  assert.doesNotMatch(quotedAk, /AKIAXXXX|seCrEt/);
  assert.match(quotedAk, /trailing/);
  for (const prose of ['task: migrate the database', 'risk: high severity', 'disk: 100GB']) {
    assert.equal(redactSecrets(prose), prose, `${prose} must survive verbatim`);
  }
  assert.equal(redactSecrets('--secret-ref=secret://user/hw-sk'), '--secret-ref=secret://user/hw-sk');
  assert.equal(redactSecrets('secret://user/hw-sk'), 'secret://user/hw-sk');
  assert.equal(redactSecrets('{"ref":"secret://user/hw-sk"}'), '{"ref":"secret://user/hw-sk"}');
});

test('redactSecrets does not mis-redact compound keys such as tokenizer', () => {
  assert.equal(redactSecrets('tokenize=abc\ntokenizer=xyz'), 'tokenize=abc\ntokenizer=xyz');
  const obj = redactSecrets({ tokenizer: 'xyz', token: 't1' }) as { tokenizer: string; token: string };
  assert.equal(obj.tokenizer, 'xyz');
  assert.equal(obj.token, '<redacted>');
});

test('redactSecrets keeps secret:// refs and secret_* metadata on the object path', () => {
  const obj = redactSecrets({
    secret_ref: 'secret://user/hw-sk',
    secret_name: 'prod/db',
    secret_id: 's-1',
    normal: 'keep',
  }) as Record<string, string>;
  assert.equal(obj.secret_ref, 'secret://user/hw-sk');
  assert.equal(obj.secret_name, 'prod/db');
  assert.equal(obj.secret_id, 's-1');
  assert.equal(obj.normal, 'keep');
  // The JSON string path parses into the object path, so it keeps the same
  // exemption instead of redacting the ref/metadata as a whole value.
  assert.equal(
    redactSecrets('{"secret_ref":"secret://user/hw-sk","secret_name":"prod/db"}'),
    '{"secret_ref":"secret://user/hw-sk","secret_name":"prod/db"}',
  );
  // Key=value string forms keep the same exemption.
  assert.equal(redactSecrets('secret_name=prod/db'), 'secret_name=prod/db');
  assert.equal(redactSecrets('secret_id=s-1'), 'secret_id=s-1');
  // A bare key literally named `secret` is still a secret.
  assert.equal((redactSecrets({ secret: 's3cr3t' }) as { secret: string }).secret, '<redacted>');
});

test('redactSecrets keeps legacy wide key-name coverage on object and string paths', () => {
  for (const key of ['access_token_key', 'access_value_key', 'api_signing_key', 'private_signing_key']) {
    const obj = redactSecrets({ [key]: 'cred-1' }) as Record<string, string>;
    assert.equal(obj[key], '<redacted>', `object key ${key}`);
    assert.equal(redactSecrets(`${key}=cred-1`), `${key}=<redacted>`, `string key ${key}`);
    // The JSON string path parses into the object path, so the wide
    // vocabulary covers JSON-echoed payloads of the same keys (#1308 F1).
    assert.equal(
      redactSecrets(`{"${key}":"SECRETVAL","note":"keep"}`),
      `{"${key}":"<redacted>","note":"keep"}`,
      `JSON string key ${key}`,
    );
  }
});

// The F2 split must not lose the string-path half of the secret doctrine:
// bare secret= values redact, real secret key spellings redact, and the
// exemption stays anchored to secret:// refs only.
test('redactSecrets keeps bare secret= and secret_key redaction beside the exemption (#1308 F2)', () => {
  assert.equal(redactSecrets('secret=PLAIN'), 'secret=<redacted>');
  assert.equal(redactSecrets('--secret-ref=secret://user/hw-sk'), '--secret-ref=secret://user/hw-sk');
  assert.equal(redactSecrets('secret://user/hw-sk'), 'secret://user/hw-sk');
  assert.equal((redactSecrets({ secret_key: 'sk-xxx' }) as { secret_key: string }).secret_key, '<redacted>');
  assert.equal((redactSecrets({ secretary: 'keep' }) as { secretary: string }).secretary, 'keep');
});

test('redactSecrets leaves non-sensitive JSON text byte-stable', () => {
  // No sensitive key: precision, number spelling, escapes and whitespace stay
  // exactly as supplied instead of round-tripping through JSON.parse.
  assert.equal(redactSecrets('{"id":12345678901234567890}'), '{"id":12345678901234567890}');
  assert.equal(redactSecrets('{ "a": 1.0 }'), '{ "a": 1.0 }');
  assert.equal(redactSecrets('{"a":"\\u00e9"}'), '{"a":"\\u00e9"}');
});

test('redactSecrets covers access_key_id / accessKeyId / access-key-id across all paths (#1308 F1)', () => {
  for (const key of ['access_key_id', 'accessKeyId', 'access-key-id']) {
    assert.equal(redactSecrets(`${key}=SECRETVAL`), `${key}=<redacted>`, `string key ${key}`);
    assert.equal(redactSecrets(`${key}: SECRETVAL`), `${key}: <redacted>`, `colon key ${key}`);
    assert.equal(
      redactSecrets(`{"${key}":"SECRETVAL","note":"keep"}`),
      `{"${key}":"<redacted>","note":"keep"}`,
      `JSON string key ${key}`,
    );
    const obj = redactSecrets({ [key]: 'SECRETVAL' }) as Record<string, string>;
    assert.equal(obj[key], '<redacted>', `object key ${key}`);
  }
});

test('redactSecrets redacts space-separated secret flags without swallowing operation names (#651)', () => {
  assert.equal(
    redactSecrets('hcloud ECS CreateServers --adminPass MySecret123'),
    'hcloud ECS CreateServers --adminPass <redacted>',
  );
  assert.equal(
    redactSecrets('hcloud ECS CreateServers --admin_pass UnderSecret123'),
    'hcloud ECS CreateServers --admin_pass <redacted>',
  );
  assert.equal(
    redactSecrets('hcloud ECS CreateServers --server.1.adminPass DottedSecret123'),
    'hcloud ECS CreateServers --server.1.adminPass <redacted>',
  );
  assert.equal(
    redactSecrets('hcloud IAM KeystoneCreateUserToken --adminPass Secret123'),
    'hcloud IAM KeystoneCreateUserToken --adminPass <redacted>',
  );
  assert.equal(
    redactSecrets('hcloud ECS CreateServers --password --region=cn-north-4'),
    'hcloud ECS CreateServers --password --region=cn-north-4',
  );
  // Array form: the flag and value are separate argv elements.
  assert.deepEqual(redactSecrets(['ECS', 'CreateServers', '--adminPass', 'Secret123']), [
    'ECS',
    'CreateServers',
    '--adminPass',
    '<redacted>',
  ]);
});
