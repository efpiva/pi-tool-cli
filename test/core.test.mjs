import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { argumentObject, callFlags, parseCall } from '../dist/cli-args.js';
import { loadConfig, toolPolicy } from '../dist/config.js';
import { stripAppendedSections } from '../dist/prompt.js';

const policy = toolPolicy({ hide: ['browser_*', 'memory_?', 'lsp_{status,definition}', 'scratchpad'], keep: ['browser_status', 'lsp_status'] });

test('hide globs and exact names; keep overrides even when initially inactive', () => {
  assert.deepEqual(['browser_click', 'memory_q', 'lsp_definition', 'scratchpad'].filter(policy.hidden),
    ['browser_click', 'memory_q', 'lsp_definition', 'scratchpad']);
  assert.deepEqual(policy.active(['bash', 'browser_click', 'browser_status'], ['browser_status', 'lsp_status']),
    ['bash', 'browser_status', 'lsp_status']);
  assert.equal(policy.hidden('scratchpad_extra'), false);
  assert.equal(policy.hidden('memory_query'), false);
});

test('environment config replaces settings and invalid types are rejected', async t => {
  const dir = await mkdtemp('/tmp/ptc-config-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'settings.json'), '{"pi-tool-cli":{"hide":["browser_*"]}}');
  assert.deepEqual((await loadConfig(dir)).hide, ['browser_*']);
  assert.deepEqual((await loadConfig(dir, '{"keep":["bash"]}')).hide, []);
  await assert.rejects(loadConfig(dir, '{"hide":"browser_*"}'), /hide must be an array/);
});

test('prompt scrubber removes only named appended sections and marker paragraphs', () => {
  const base = 'Base\n\n## Browser Control\nkeep base instructions';
  const tail = '\n\n## Browser Control\nnoise\n### Details\nmore noise\n\n## Other\nkeep extra\n\nAvailable knowledge bases: first\nsecond\n\nkeep this too';
  const rules = ['## Browser Control', 'Available knowledge bases:'];
  assert.equal(stripAppendedSections(base, base + tail, rules), `${base}\n\n## Other\nkeep extra\n\n\nkeep this too`);
  assert.equal(stripAppendedSections(base, 'replacement' + tail, rules), 'replacement' + tail);
  assert.equal(stripAppendedSections(base, base + tail, []), base + tail);
  assert.equal(stripAppendedSections(base, base + '\n\n## Browser Control\nnoise', rules), base);
});

test('call input and output modes are independent except JSON input implies raw output', () => {
  assert.deepEqual(parseCall(['--json', '{"i":1}']), { flags: [], json: '{"i":1}', raw: true, stdin: false });
  assert.deepEqual(parseCall(['--stdin', '--json']), { flags: [], json: undefined, raw: true, stdin: true });
  assert.deepEqual(parseCall(['--word=--literal', '--n', '-2']).flags, [['word', '--literal'], ['n', '-2']]);
  for (const args of [['--stdin', '--n', '2'], ['--json', '{}', '--stdin'], ['--n'], ['--n', '1', '--n', '2']]) {
    assert.throws(() => parseCall(args));
  }
  assert.throws(() => argumentObject('[]'), /JSON object/);
});

test('parameter flags preserve strings and use JSON schema types for scalars and composites', () => {
  const parameters = { properties: {
    word: { type: 'string' }, n: { type: 'integer' }, b: { type: 'boolean' }, nested: { type: 'object' },
    a: { type: 'array' }, optional: { anyOf: [{ type: 'boolean' }, { type: 'null' }] },
  } };
  const flags = [['word', '001'], ['n', '-2'], ['b', 'false'], ['nested', '{"a":1}'], ['a', '[2,3]'], ['optional', 'null']];
  assert.deepEqual(callFlags(flags, parameters), { word: '001', n: -2, b: false, nested: { a: 1 }, a: [2, 3], optional: null });
  assert.throws(() => callFlags([['n', '1.5']], parameters), /expects integer/);
  assert.throws(() => callFlags([['b', '0']], parameters), /expects boolean/);
});
