---
name: codex
description: >-
  General entrypoint for integrating Antigravity with the local OpenAI Codex CLI:
  check setup, delegate standalone debugging/coding tasks, inspect or cancel background
  Codex jobs, and list or close CR sessions. Use for /codex or when the user asks
  "检查 Codex 配置", "委派给 Codex", "ask Codex to fix/investigate X", or checks Codex job/session status.
  For interactive code reviews and rechecks, prefer codex-review, codex-recheck, or codex-adversarial.
---

# Codex Bridge (`/codex`)

Manage local OpenAI Codex CLI setup, standalone task delegation, background jobs, and tracked CR sessions.

## Resolve the Runner

```bash
RUNNER=".agents/plugins/codex/scripts/codex-runner.mjs"
[ -f "$RUNNER" ] || RUNNER=".agent/plugins/codex/scripts/codex-runner.mjs"
[ -f "$RUNNER" ] || RUNNER="_agents/plugins/codex/scripts/codex-runner.mjs"
[ -f "$RUNNER" ] || RUNNER="_agent/plugins/codex/scripts/codex-runner.mjs"
[ -f "$RUNNER" ] || RUNNER="$HOME/.gemini/config/plugins/codex/scripts/codex-runner.mjs"
```

## Command Routing

| User Intent | Action / Command |
|---|---|
| Interactive CR (initial review) | Follow `codex-review` (`/codex-review`) |
| Convergent CR re-review / rebuttal | Follow `codex-recheck` (`/codex-recheck`) |
| Adversarial design review | Follow `codex-adversarial` (`/codex-adversarial`) |
| Check Codex CLI & auth status | `node "$RUNNER" setup [--json]` |
| List tracked CR sessions | `node "$RUNNER" sessions [--all] [--json]` |
| Close an open CR session early | `node "$RUNNER" close-review [review-id] [--reason "..."]` |
| Delegate debugging / coding task | Route to `codex-rescue` subagent, or run `node "$RUNNER" task [flags] "<prompt>"` |
| Check / fetch / cancel background jobs | `node "$RUNNER" status [job-id] [--all]` · `result [job-id]` · `cancel [job-id]` |

## Task Delegation Rules (`task`)

- **Default read-only**: Omit `--write` unless the user clearly wants Codex to edit files (`workspace-write` sandbox).
- **Foreground vs `--background`**:
  - Quick, bounded read-only questions → foreground.
  - `--write`, multi-step refactors, or long investigations → add `--background` so the terminal does not block; report the job ID immediately and check later with `status` / `result`.
- **Session continuity**: Prefer `--session <session-id>` (captured in previous output) over `--resume-last` when continuing a specific Codex thread; pass `--fresh` to force a clean thread.
- **Model / effort**: Leave `--model` and `--effort` unset unless requested (`--effort low|medium|high|xhigh`).
- **Setup failure**: If `setup` reports Codex is not installed (`npm install -g @openai/codex`) or not logged in (`codex login`), stop and show the remediation steps.
