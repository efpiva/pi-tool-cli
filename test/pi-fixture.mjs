import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createBashTool } from '@earendil-works/pi-coding-agent';

export default function(pi) {
  let count = 0;
  pi.on('session_start', () => {
    const register = name => pi.registerTool({
      name, label: name, description: 'Count invocations in the live session',
      parameters: { type: 'object', properties: { step: { type: 'integer' } }, required: ['step'] },
      prepareArguments: args => args.legacy === undefined ? args : { step: args.legacy },
      async execute(id, { step }, signal, _update, ctx) {
        assert.match(id, /^pi-tool-/);
        assert.ok(signal instanceof AbortSignal);
        if (step < 0) throw new Error('negative step');
        count += step;
        return { content: [], details: { count, session: ctx.sessionManager.getSessionId(), cwd: ctx.cwd } };
      },
    });
    register('probe_counter');
    register('probe_keep');
  });
  pi.on('tool_call', event => {
    if (event.toolName === 'probe_counter' && event.input.step === 99) return { block: true, reason: 'fixture blocked' };
  });
  pi.on('tool_result', event => {
    if (event.toolName === 'probe_counter' && !event.isError) return { content: [{ type: 'text', text: 'result hook' }] };
  });
  pi.registerCommand('bridge-self-test', {
    description: 'Test bridge in a real Pi session',
    async handler(_args, ctx) {
      const cli = process.env.PTC_CLI;
      const run = async argv => pi.exec(cli, argv, { timeout: 5000 });
      const original = process.env.PI_TOOL_SOCKET;
      assert.ok(original);
      assert.ok(pi.getActiveTools().includes('probe_keep'));
      assert.ok(!pi.getActiveTools().includes('probe_counter'));
      pi.setActiveTools([...pi.getActiveTools(), 'probe_counter'].filter(name => name !== 'probe_keep'));
      assert.ok(pi.getActiveTools().includes('probe_keep'));
      assert.ok(!pi.getActiveTools().includes('probe_counter'));
      const first = await run(['call', 'probe_counter', '--json', '{"legacy":2}']);
      assert.equal(first.code, 0, first.stderr);
      assert.deepEqual(JSON.parse(first.stdout), {
        ok: true, content: [{ type: 'text', text: 'result hook' }], isError: false,
        details: { count: 2, session: ctx.sessionManager.getSessionId(), cwd: ctx.cwd },
      });
      // Use Pi's own BashTool to prove the spawned shell receives PI_TOOL_SOCKET.
      const bash = createBashTool(ctx.cwd);
      const command = '"$PTC_CLI" call probe_counter --step 3 --raw';
      const second = await bash.execute('bash-proof', { command }, undefined, undefined, ctx);
      assert.equal(JSON.parse(second.content[0].text).details.count, 5);
      const blocked = await run(['call', 'probe_counter', '--step', '99']);
      assert.equal(blocked.code, 1);
      assert.match(blocked.stderr, /fixture blocked/);
      const invalid = await run(['call', 'probe_counter']);
      assert.equal(invalid.code, 1);
      assert.match(invalid.stderr, /Validation failed/);
      const thrown = await run(['call', 'probe_counter', '--step', '-1']);
      assert.equal(thrown.code, 1);
      assert.match(thrown.stderr, /negative step/);
      const kept = await run(['call', 'probe_keep', '--step', '8']);
      assert.equal(kept.code, 1);
      assert.match(kept.stderr, /not bridged/);
      await ctx.reload();
      assert.notEqual(process.env.PI_TOOL_SOCKET, original);
      const exec = promisify(execFile);
      await assert.rejects(exec(cli, ['--socket', original, 'status']), /ENOENT/);
      const status = await exec(cli, ['status']);
      assert.match(status.stdout, /1 hidden/);
      process.stderr.write('bridge-self-test passed\n');
    },
  });
}
