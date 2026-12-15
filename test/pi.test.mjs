import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const path = relative => fileURLToPath(new URL(relative, import.meta.url));
const exec = promisify(execFile);

test('Pi 0.85.1 invokes the real registered handler and rotates the socket on reload', async t => {
  const dir = await mkdtemp('/tmp/ptc-pi-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const profile = join(dir, 'agent');
  const socketDir = join(dir, 'run');
  await mkdir(profile);
  const invocation = exec(path('../node_modules/.bin/pi'), [
    '-p', '--no-session', '--mode', 'json', '--no-extensions',
    '-e', path('../dist/extension.js'), '-e', path('./pi-fixture.mjs'), '/bridge-self-test',
  ], { cwd: dir, timeout: 20000, env: {
    ...process.env,
    PI_OFFLINE: '1',
    PI_CODING_AGENT_DIR: profile,
    PI_TOOL_CLI_CONFIG: JSON.stringify({ hide: ['probe_*'], keep: ['probe_keep'], socketDir }),
    PTC_CLI: path('../bin/pi-tool'),
  } });
  invocation.child.stdin.end();
  const result = await invocation;
  assert.match(result.stderr, /bridge-self-test passed/);
  assert.deepEqual(await readdir(socketDir), []);
});
