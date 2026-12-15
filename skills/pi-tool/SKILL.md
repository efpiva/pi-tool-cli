---
name: pi-tool
description: Discover and call hidden Pi extension tools through the current session's pi-tool CLI.
---

Use `pi-tool list` or `pi-tool list --prefix NAME` to find a tool. Run `pi-tool describe TOOL` for its argument schema, then `pi-tool call TOOL --json '{...}'`. Text is printed directly; read any image path it prints. If the socket is stale, use the current Pi session's shell. Do not retry a mutation just because its reply was lost.
