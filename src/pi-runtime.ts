import { randomUUID } from 'node:crypto';
import type { AgentSession, ExtensionAPI, ExtensionRunner } from '@earendil-works/pi-coding-agent';
import type { validateToolArguments, ToolCall } from '@earendil-works/pi-ai';
import { type Config, toolPolicy } from './config.js';
import { stripAppendedSections } from './prompt.js';
import { failure } from './socket.js';

// This is the only module that depends on Pi's private runtime shape.
type WrappedTool = AgentSession['agent']['state']['tools'][number];
type LiveSession = Pick<AgentSession, 'sessionManager' | 'setActiveToolsByName'> & {
  _toolRegistry: Map<string, WrappedTool>;
  _extensionRunner: ExtensionRunner;
};

type Host = { AgentSession: typeof AgentSession; version: string; validate: typeof validateToolArguments };

function locateSession(pi: ExtensionAPI, sessionId: string, { AgentSession, version }: Host): LiveSession {
  if (version !== '0.85.1') throw new Error(`Pi ${version} is unsupported; pi-tool-cli requires Pi 0.85.1`);
  const original = AgentSession.prototype.getAllTools;
  let captured: AgentSession | undefined;
  // The bound API calls AgentSession.getAllTools synchronously on its own session.
  // Restore before returning or awaiting so no other session inherits this hook.
  AgentSession.prototype.getAllTools = function (this: AgentSession) {
    captured = this;
    return original.call(this);
  };
  try { pi.getAllTools(); }
  finally { AgentSession.prototype.getAllTools = original; }
  const session = captured as LiveSession | undefined;
  if (session?.sessionManager.getSessionId() !== sessionId || !(session._toolRegistry instanceof Map) || !session._extensionRunner) {
    throw new Error('Could not locate the live Pi tool registry; no tools were hidden');
  }
  return session;
}

export function createRuntime(pi: ExtensionAPI, sessionId: string, config: Config, host: Host) {
  const session = locateSession(pi, sessionId, host);
  const runner = session._extensionRunner;
  const policy = toolPolicy(config);
  const catalog = () => {
    const active = new Set(pi.getActiveTools());
    return pi.getAllTools().map(({ name, description, parameters }) => ({
      name, description, parameters, active: active.has(name), hidden: policy.hidden(name),
    }));
  };

  function activate(): () => void {
    const setActive = session.setActiveToolsByName;
    const emitStart = runner.emitBeforeAgentStart;
    const restores: (() => void)[] = [];
    if (config.hide.length || config.keep.length) {
      // Late session_start registrations and subsequent dynamic tool loaders use this same setter.
      const own = Object.getOwnPropertyDescriptor(session, 'setActiveToolsByName');
      session.setActiveToolsByName = names => setActive.call(session, policy.active(names, session._toolRegistry.keys()));
      restores.push(() => {
        if (own) Object.defineProperty(session, 'setActiveToolsByName', own);
        else Reflect.deleteProperty(session, 'setActiveToolsByName');
      });
      pi.setActiveTools(pi.getActiveTools());
    }
    if (config.stripSystemPromptSections.length) {
      const own = Object.getOwnPropertyDescriptor(runner, 'emitBeforeAgentStart');
      runner.emitBeforeAgentStart = async (prompt, images, base, options) => {
        const result = await emitStart.call(runner, prompt, images, base, options);
        if (result?.systemPrompt === undefined) return result;
        return { ...result, systemPrompt: stripAppendedSections(base, result.systemPrompt, config.stripSystemPromptSections) };
      };
      restores.push(() => {
        if (own) Object.defineProperty(runner, 'emitBeforeAgentStart', own);
        else Reflect.deleteProperty(runner, 'emitBeforeAgentStart');
      });
    }
    return () => { for (const restore of restores) restore(); };
  }

  async function call(name: string, args: Record<string, unknown>, signal: AbortSignal) {
    const tool = policy.hidden(name) ? session._toolRegistry.get(name) : undefined;
    if (!tool) throw new Error(`Tool is not bridged: ${name}`);
    const id = `pi-tool-${randomUUID()}`;
    const toolCall: ToolCall = { type: 'toolCall', id, name, arguments: tool.prepareArguments?.(args) ?? args };
    const input = host.validate(tool, toolCall);
    const gate = await runner.emitToolCall({ type: 'tool_call', toolName: name, toolCallId: id, input });
    signal.throwIfAborted();
    if (gate?.block) throw new Error(gate.reason || 'Tool execution was blocked');
    let result;
    let isError = false;
    try { result = await tool.execute(id, input, signal, () => {}); }
    catch (error) { result = failure(error); isError = true; }
    const patch = await runner.emitToolResult({
      type: 'tool_result', toolName: name, toolCallId: id, input,
      content: result.content, details: result.details, isError, usage: 'usage' in result ? result.usage : undefined,
    });
    isError = patch?.isError ?? isError;
    return { ok: !isError, content: patch?.content ?? result.content, details: patch?.details ?? result.details ?? null, isError };
  }
  return { activate, catalog, call };
}
