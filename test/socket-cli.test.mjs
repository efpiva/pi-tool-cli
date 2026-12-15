import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { chmod, lstat, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { listen, request, socketPath } from '../dist/socket.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../bin/pi-tool', import.meta.url));
const mode = async path => (await lstat(path)).mode & 0o777;
const scenario = async t => {
  const dir = await mkdtemp('/tmp/ptc-test-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
};

const tool = {
  name: 'example_echo', description: 'First line\nThe rest', active: false, hidden: true,
  parameters: { type: 'object', properties: { count: { type: 'integer' } } },
};

test('private sockets isolate activations, rotate, and make stale CLI invocations fail', async t => {
  const dir = join(await scenario(t), 'run');
  const first = socketPath(dir, 'same-session', 'first-boot', 1);
  const second = socketPath(dir, 'same-session', 'second-boot', 1);
  const rotated = socketPath(dir, 'same-session', 'first-boot', 2);
  const make = async (path, id) => {
    const server = await listen(path, async () => ({ ok: true, id }));
    t.after(server.close);
    return server;
  };
  const [old] = await Promise.all([make(first, 'first'), make(second, 'second')]);
  assert.equal(await mode(dir), 0o700);
  assert.equal(await mode(first), 0o600);
  assert.equal(await mode(second), 0o600);
  assert.deepEqual(await Promise.all([request(first, {}), request(second, {})]),
    [{ ok: true, id: 'first' }, { ok: true, id: 'second' }]);
  await old.close();
  await make(rotated, 'rotated');
  await assert.rejects(lstat(first), { code: 'ENOENT' });
  await assert.rejects(exec(cli, ['--socket', first, 'status']), /ENOENT/);
  assert.equal((await request(rotated, {})).id, 'rotated');
  assert.equal((await request(second, {})).id, 'second');
  const env = { ...process.env };
  delete env.PI_TOOL_SOCKET;
  await assert.rejects(exec(cli, ['status'], { env }), /PI_TOOL_SOCKET is not set/);
});

test('refuses an existing socket directory with broader permissions', async t => {
  const dir = await scenario(t);
  await chmod(dir, 0o755);
  await assert.rejects(listen(join(dir, 'bad.sock'), async () => ({})), /0700/);
  assert.equal(await mode(dir), 0o755);
});

function rawExchange(path, head, tail = '') {
  return new Promise((resolve, reject) => {
    const conn = createConnection(path);
    let text = '';
    conn.on('error', reject);
    conn.on('data', data => { text += data; });
    conn.on('end', () => resolve(JSON.parse(text)));
    conn.on('connect', () => conn.write(head, () => conn.end(tail)));
  });
}

test('NDJSON accepts fragmented UTF-8 requests, rejects malformed frames and never executes two requests', async t => {
  const path = join(await scenario(t), 's.sock');
  let calls = 0;
  const server = await listen(path, async value => ({ ok: true, value, calls: ++calls }));
  t.after(server.close);
  const payload = Buffer.from('{"x":"🍊"}\n');
  assert.deepEqual(await rawExchange(path, payload.subarray(0, 7), payload.subarray(7)), { ok: true, value: { x: '🍊' }, calls: 1 });
  const error = await rawExchange(path, 'not json\n');
  assert.equal(error.isError, true);
  assert.equal((await rawExchange(path, '{}\n{}\n')).ok, false);
  assert.equal(calls, 1);
});

test('CLI displays metadata, passes flags and stdin, spools private images, and reports errors', async t => {
  const dir = await scenario(t);
  const path = join(dir, 's.sock');
  const image = Buffer.from([1, 2, 3]);
  const server = await listen(path, async message => {
    if (message.op === 'status') return { ok: true, data: { socket: path, active: 2, hidden: 1 } };
    if (message.op === 'list') return { ok: true, data: [tool] };
    if (message.op === 'describe') return { ok: true, data: tool };
    if (message.name === 'not_bridged') throw new Error('Tool is not bridged');
    return {
      ok: true, content: [{ type: 'text', text: 'text only' }, { type: 'image', data: image.toString('base64'), mimeType: 'image/png' }],
      details: message.args, isError: false,
    };
  });
  t.after(server.close);
  const env = { ...process.env, PI_TOOL_SOCKET: path, TMPDIR: dir };
  const run = (...args) => exec(cli, args, { env });
  assert.match((await run('status')).stdout, /2 active, 1 hidden/);
  assert.equal((await run('list', '--prefix', 'example')).stdout, 'example_echo\tFirst line\n');
  assert.equal((await run('list', '--prefix', 'other')).stdout, '');
  assert.deepEqual(JSON.parse((await run('describe', 'example_echo', '--json')).stdout), tool);
  const { stdout } = await run('call', 'example_echo', '--count', '2', '--raw');
  assert.deepEqual(JSON.parse(stdout).details, { count: 2 });
  const input = await new Promise((resolve, reject) => {
    const child = spawn(cli, ['call', 'example_echo', '--stdin', '--json'], { env });
    let output = '';
    child.stdout.on('data', bytes => { output += bytes; });
    child.on('error', reject);
    child.on('close', code => code ? reject(new Error(`exit ${code}`)) : resolve(JSON.parse(output)));
    child.stdin.end('{"count":3}');
  });
  assert.deepEqual(input.details, { count: 3 });
  const [text, file] = (await run('call', 'example_echo')).stdout.trimEnd().split('\n');
  assert.equal(text, 'text only');
  assert.match(file, /\/image-1\.png$/);
  assert.deepEqual(await readFile(file), image);
  assert.equal(await mode(file), 0o600);
  assert.equal(await mode(dirname(file)), 0o700);
  await assert.rejects(run('call', 'not_bridged'), /Tool is not bridged/);
  await assert.rejects(run('call', 'not_bridged', '--raw'), error => error.code === 1 && JSON.parse(error.stdout).isError);
  await assert.rejects(run('call', 'example_echo', '--json', '[]'), /must be a JSON object/);
  const skill = (await run('gen-skills', '--out', dir, '--group-by-prefix')).stdout.trim();
  assert.equal(skill, join(dir, 'pi-tool-example', 'SKILL.md'));
  assert.match(await readFile(skill, 'utf8'), /example_echo/);
  await assert.rejects(run('gen-skills', '--out', dir, '--group-by-prefix'), /EEXIST/);
});
