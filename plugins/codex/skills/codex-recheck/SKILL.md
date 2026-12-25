---
name: codex-recheck
description: >-
  Run a scope-locked convergent re-review (Round 2..3) on an existing Codex CR session
  after applying fixes or preparing rebuttal rationale. Use for /codex-recheck or when
  the user says "让 Codex 复审", "recheck with Codex", "复核刚才修的问题", or "把理由发给 Codex 复核".
---

# Codex Convergent Recheck (`/codex-recheck`)

Resume the **exact same Codex review session** to verify fixes or evaluate rebuttal rationale under strict convergence constraints (no moving goalposts, no new `[P2]` nitpicks, hard 3-round circuit-breaker).

## Resolve the Runner

```bash
RUNNER=".agents/plugins/codex/scripts/codex-runner.mjs"
[ -f "$RUNNER" ] || RUNNER=".agent/plugins/codex/scripts/codex-runner.mjs"
[ -f "$RUNNER" ] || RUNNER="_agents/plugins/codex/scripts/codex-runner.mjs"
[ -f "$RUNNER" ] || RUNNER="_agent/plugins/codex/scripts/codex-runner.mjs"
[ -f "$RUNNER" ] || RUNNER="$HOME/.gemini/config/plugins/codex/scripts/codex-runner.mjs"
```

## Execution

1. Build a concise, factual `--notes` summary covering every open `[P0]`/`[P1]` finding from the previous round:
   - For fixed items: state exact file/change and verification command result (e.g. `#1 fixed null guard in auth.ts:48; npm test passed`).
   - For disputed / by-design items: state concrete codebase evidence explaining why no code change is needed.
2. Run `recheck` (omit `--review` to target the latest open review session for this repository and branch, or pass `--review <review-id>` / `--session <session-id>` explicitly):
   ```bash
   node "$RUNNER" recheck [--review <review-id>] [--model <name>] [--effort <level>] [--background] --notes "<structured summary>"
   ```
3. Report Codex's per-finding statuses (`[RESOLVED]`, `[ACCEPTED_RATIONALE]`, `[UNRESOLVED]`, `[NEW-REGRESSION P0/P1]`) and final `VERDICT` faithfully.

## Convergence Guardrails

- If `VERDICT: APPROVED`: the session is automatically marked `converged`. Stop and confirm closure to the user.
- If the runner reports `max_rounds_reached` (exit code `2`, Round `3/3` reached): **stop looping immediately**. Do not pass `--force` unless the user explicitly asks for an extra override round. Summarize the remaining unresolved or disputed items concisely so the user can make the final decision (and optionally run `node "$RUNNER" close-review <review-id> --reason "accepted by user"` once decided).
- If Codex raises an off-scope nitpick despite the scope lock, ignore it during triage unless it is a genuine `[NEW-REGRESSION P0/P1]` caused by the fix lines.
