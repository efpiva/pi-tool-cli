# pi-tool-cli

Move selected Pi tools out of the model's tool list without unloading their extensions. Call the same tool handlers through `pi-tool` in a shell spawned by the live Pi session. The bridge registers no model tools and adds no system-prompt text.

## Install

Requires Pi **0.85.1**, Node **22.20+**, and a Unix-like OS. From a checkout or a copy of this package:

```sh
npm ci
npm run build
pi install "$PWD"
export PATH="$PWD/bin:$PATH"  # or install the npm package's pi-tool executable on PATH
```

To try the extension without installing it, run `pi -e /absolute/path/to/pi-tool-cli/dist/extension.js`. Pi's package installer loads the extension, but does not put `pi-tool` on your shell's `PATH`.

The starter skill is opt-in, so installing the extension does not add a skill entry to the system prompt. To enable it, copy `skills/pi-tool` to `~/.pi/agent/skills/` and reload.

## Configure

Add a `pi-tool-cli` object to `~/.pi/agent/settings.json` (or the settings file in `PI_CODING_AGENT_DIR`):

```json
{
  "pi-tool-cli": {
    "hide": ["browser_*", "knowledge_*", "graphify_*", "memory_*", "scratchpad", "lsp_*", "schedule_prompt"],
    "keep": ["memory_status"],
    "socketDir": "~/.pi-tool-cli/run"
  }
}
```

- An empty `hide` list hides nothing. `hide` and `keep` accept exact names or globs (`browser_*` matches that prefix). `keep` wins and keeps matching registered tools active. Pi's own allow/exclude list still determines which tools enter the registry.
- `PI_TOOL_CLI_CONFIG` accepts a JSON object and replaces this package's settings for that process. Example: `PI_TOOL_CLI_CONFIG='{"hide":["browser_*"]}' pi -e ./dist/extension.js`.
- Optional `stripSystemPromptSections` removes known blocks appended by extensions' `before_agent_start` hooks. For example: `["## Browser Control", "Available knowledge bases:"]`. An exact Markdown heading removes its section up to the next heading of the same or higher level. A non-heading marker matches the start of a line and removes its paragraph. The scrubber runs after the hook chain and leaves the base prompt, unrelated parts of the suffix, and hook-supplied messages alone. If an extension rewrites the base rather than appending to it, the scrubber leaves the prompt alone. Inspect the blocks before enabling a rule: stripping guidance can change agent behavior.

## Use

```sh
pi-tool status
pi-tool list --prefix browser_
pi-tool list --all --json
pi-tool describe browser_status
pi-tool call browser_status
pi-tool call browser_screenshot --fullPage false
pi-tool call browser_status --json '{}'
printf '{}\n' | pi-tool call browser_status --stdin
pi-tool gen-skills --out ./generated-skills --group-by-prefix
```

`list` shows bridged tools. `list --all` includes active and inactive tools for inspection, but `call` only runs tools matched by `hide` and not `keep`. `describe` reads metadata for any registered tool. Parameter flags use schema types for booleans, numbers, arrays, and objects. For ambiguous schemas, use JSON. `--param=VALUE` works for strings that start with `--`.

By default `call` prints text results to stdout and writes each image to a private temp file, printing its path. Remove the temp files when done. Use `--raw` or `--json` for `{ok, content, details, isError}`. `--json '{...}'` supplies arguments and also selects raw output; use `--stdin` or parameter flags for text output with arguments. Tool errors, invalid arguments, and connection failures return a nonzero exit status. A lost reply after submission does not prove the tool did not run.

`/pi-tool-status` shows the socket path and counts. New Pi shell commands inherit `PI_TOOL_SOCKET`; an external shell can use `pi-tool --socket /path/from/status …`. Reloading or replacing the session rotates the socket, and a saved old path fails rather than selecting another session. The socket directory must be user-owned with mode `0700`, and each socket is `0600`. Use a short path on systems with a small Unix socket path limit. This is a same-OS-user bridge, not a sandbox or a remote API. Only hide tools you want to make callable from that user's shell.

## Pi 0.85.1 compatibility

`ExtensionAPI.getAllTools()` returns metadata only. Pi's loader stores the real registration, and `AgentSession` wraps it with the live runner's context and keeps it in its registry even when the tool is inactive. `pi-tool-cli` uses one temporary, synchronous hook on `AgentSession.getAllTools` to capture the session behind the extension API. It restores the prototype immediately and verifies session identity before changing anything. Instance hooks filter later tool activation and optionally strip appended prompt blocks. No Pi files are patched, and no tools or other extensions are loaded a second time.

Calls use Pi's argument preparation and schema validator, the live executable wrapper, and the runner's `tool_call` and `tool_result` hooks, including permission denials. The original extension state and context stay in the same process. The bridge does not fabricate an assistant tool call, persist a separate tool-result transcript row, or expose TUI renderers and streaming progress. Tools that require such agent-turn bookkeeping or a particular UI mode are still subject to those constraints. The adapter is version-checked; use the Pi-provided runtime, not a second install of `@earendil-works/pi-coding-agent` in this package's dependency tree.

The socket takes one JSON request and sends one JSON reply, both newline-terminated. It limits requests to 1 MiB and replies to 32 MiB. The CLI never discovers or falls back to another socket.

## Develop

```sh
npm ci
npm test
```

Tests exercise the CLI and socket plus an isolated real Pi 0.85.1 process with no model request. Build artifacts are checked in so Pi can install the Git checkout without development dependencies. Rebuild them when changing `src/`.
