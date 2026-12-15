import { randomUUID } from 'node:crypto';
import { AgentSession, getAgentDir, VERSION } from '@earendil-works/pi-coding-agent';
import { validateToolArguments } from '@earendil-works/pi-ai';
import { isRecord, loadConfig } from './config.js';
import { createRuntime } from './pi-runtime.js';
import { errorMessage, listen, socketPath } from './socket.js';
export default function piToolCli(pi) {
    const bootId = randomUUID();
    let generation = 0;
    let activation;
    let startupError;
    async function stop() {
        const previous = activation;
        activation = undefined;
        if (!previous)
            return;
        if (process.env.PI_TOOL_SOCKET === previous.path)
            delete process.env.PI_TOOL_SOCKET;
        await previous.close();
    }
    pi.on('session_start', async (_event, ctx) => {
        await stop();
        startupError = undefined;
        try {
            const config = await loadConfig(getAgentDir());
            const sessionId = ctx.sessionManager.getSessionId();
            // Pi supplies these host modules to the extension entrypoint, not necessarily to its submodules.
            const runtime = createRuntime(pi, sessionId, config, { AgentSession, version: VERSION, validate: validateToolArguments });
            const path = socketPath(config.socketDir, sessionId, bootId, ++generation);
            const status = () => ({
                socket: path,
                active: pi.getActiveTools().length,
                hidden: runtime.catalog().filter(tool => tool.hidden).length,
            });
            const socket = await listen(path, async (message, signal) => {
                if (!isRecord(message))
                    throw new Error('Expected an NDJSON request object');
                switch (message.op) {
                    case 'status': return { ok: true, data: status() };
                    case 'list': return { ok: true, data: runtime.catalog().filter(tool => message.all === true || tool.hidden) };
                    case 'describe': {
                        const tool = runtime.catalog().find(item => item.name === message.name);
                        if (!tool)
                            throw new Error(`Unknown tool: ${String(message.name)}`);
                        return { ok: true, data: tool };
                    }
                    case 'call': {
                        if (typeof message.name !== 'string' || !isRecord(message.args))
                            throw new Error('Expected a tool name and an argument object');
                        return runtime.call(message.name, message.args, signal);
                    }
                    default: throw new Error('Unknown socket operation');
                }
            });
            try {
                const restore = runtime.activate();
                activation = { path, status, close: async () => { restore(); await socket.close(); } };
                process.env.PI_TOOL_SOCKET = path;
            }
            catch (error) {
                await socket.close();
                throw error;
            }
        }
        catch (error) {
            startupError = errorMessage(error);
            if (ctx.hasUI)
                ctx.ui.notify(`pi-tool-cli: ${startupError}`, 'error');
            else
                process.stderr.write(`pi-tool-cli: ${startupError}\n`);
        }
    });
    pi.on('session_shutdown', stop);
    pi.registerCommand('pi-tool-status', {
        description: 'Show the Pi tool socket and tool counts',
        handler: async (_args, ctx) => {
            if (!activation) {
                ctx.ui.notify(`pi-tool-cli unavailable${startupError ? `: ${startupError}` : ''}`, 'warning');
                return;
            }
            const { socket, active, hidden } = activation.status();
            ctx.ui.notify(`${socket}\n${active} active, ${hidden} hidden`, 'info');
        },
    });
}
