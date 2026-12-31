import assert from 'node:assert/strict';
import test from 'node:test';

import { validateToolsListParams } from '../plugins/huaweicloud-core/src/mcp-protocol.ts';

const listRequest = (params: unknown, includeParams = true) =>
  ({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/list',
    ...(includeParams ? { params } : {}),
  }) as unknown as Parameters<typeof validateToolsListParams>[0];

test('validateToolsListParams accepts omitted params and object params (#817 D9-2)', () => {
  assert.equal(validateToolsListParams(listRequest(undefined, false)), null, 'omitted params is legal');
  assert.equal(validateToolsListParams(listRequest({})), null, 'empty object is legal');
  assert.equal(validateToolsListParams(listRequest({ cursor: 'next-page' })), null, 'cursor params is legal');
});

test('validateToolsListParams rejects non-object params with -32602 (#817 D9-2)', () => {
  const invalid: [string, unknown][] = [
    ['string', 'not-an-object'],
    ['number', 42],
    ['boolean', false],
    ['array', []],
    ['null', null],
  ];
  for (const [label, params] of invalid) {
    const error = validateToolsListParams(listRequest(params));
    assert.ok(error, `${label} params must be rejected`);
    assert.equal(error.code, -32602, `${label} params must map to Invalid params`);
    assert.match(error.message, /Invalid params/);
    assert.match(error.message, /tools\/list/);
  }
});

test('validateToolsListParams leaves other methods alone (#817 D9-2)', () => {
  const toolsCall = {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: 'not-an-object',
  } as unknown as Parameters<typeof validateToolsListParams>[0];
  assert.equal(validateToolsListParams(toolsCall), null);
});
