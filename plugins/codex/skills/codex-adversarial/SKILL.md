---
name: codex-adversarial
description: >-
  Run a steerable adversarial design and architecture review with local OpenAI Codex CLI
  that challenges assumptions, failure modes, and tradeoffs, then feeds into convergent triage
  and recheck. Use for /codex-adversarial or when the user asks to "对抗式评审", "挑战一下设计方案",
  or "adversarial review with Codex".
---

# Codex Adversarial Design Review (`/codex-adversarial`)

Challenge the **design direction, hidden assumptions, and real-world failure modes** (auth, data loss, rollback, race conditions, reliability, scale) with Codex in read-only mode, while preserving strict convergence via triage and `recheck`.

## Resolve the Runner

```bash
RUNNER=".agents/plugins/codex/scripts/codex-runner.mjs"
[ -f "$RUNNER" ] || RUNNER=".agent/plugins/codex/scripts/codex-runner.mjs"
[ -f "$RUNNER" ] || RUNNER="_agents/plugins/codex/scripts/codex-runner.mjs"
[ -f "$RUNNER" ] || RUNNER="_agent/plugins/codex/scripts/codex-runner.mjs"
[ -f "$RUNNER" ] || RUNNER="$HOME/.gemini/config/plugins/codex/scripts/codex-runner.mjs"
```

## Execution

1. Run read-only adversarial review (trailing free text is forwarded as extra risk focus):
   ```bash
   node "$RUNNER" adversarial-review [--base <ref>] [--scope auto|working-tree|branch] [--model <name>] [--effort <level>] [--max-rounds <n>] [--background] [focus...]
   ```
   - Only tighten a vague focus string into concrete risk areas (e.g. retry/idempotency, rollback safety, permission boundary); preserve all user constraints verbatim.
2. **Present Codex's original adversarial critique faithfully**, including `[P0]`/`[P1]` vs `[P2]` severity labels, `file:line` references, and the `Review ID` / `Codex Session ID` footer.
3. **Antigravity Triage**:
   - Separate **blocking architectural flaws (`[P0]`/`[P1]`)** from **acceptable tradeoffs (`[P2]`)** or context misunderstandings.
   - If the direction is sound with zero blocking flaws, close the session immediately:
     ```bash
     node "$RUNNER" close-review <review-id> --reason "direction sound, no blocking flaws"
     ```
   - Otherwise present the triage table and wait for the user to decide which design adjustments to implement vs defend with rationale.
4. **Convergent Follow-up**:
   - After design adjustments or rationale preparation, follow up with `node "$RUNNER" recheck --review <review-id> --notes "..."` (capped at `3` total rounds; stop on `VERDICT: APPROVED` or `max_rounds_reached`).
