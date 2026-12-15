# Current work

Moved from the README on 2026-11-06. This is a running status note, not a
reference; see [decisions](decisions.md) for the dated log.

New coding conversations edit their own `sessions/<id>/workspace`. Rewind restores
that same workspace; a fork gets independent files. Reader/Writer children share
the parent's loaded model serially, use separate messages and return a compact
report; they do not get saved KV states or create per-child checkpoints.

New conversations also keep pinned notes at the end of every prompt: the harness
adds the objective, changed files and the last tool error, and the model keeps a
plan through `update_notes`. The notes are rebuilt from saved messages.

Delegation is installed for new conversations. A child-prompt clarification is
still awaiting approval after a live Reader returned placeholder evidence without
reading a file. Its temporary-copy Reader/Writer checks passed; this is not a
quality benchmark. See [decisions](decisions.md) for status and evidence.

The model is Qwen2.5-Coder-7B-Instruct (Q4_K_M GGUF). Tool calls are read from
`<tool_call>` tags, ```json blocks and bare call lines; once a call starts, the
sidecar constrains it with a grammar, one call per reply. The harness reads a
file the request names before the model's first turn, refuses an edit whose
range would split a code block, and refuses a call identical to the one just
before it (the third in a row stops the task).
