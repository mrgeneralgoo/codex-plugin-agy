# Codex Bridge for Antigravity

将本机 **OpenAI Codex CLI**（`codex-cli 0.180+`）接入 **Google Antigravity**，主打**可收敛的交互式双 Agent CR 闭环**（初审 → Antigravity 交叉核验分流 → 修复/申诉 → 同会话范围锁定复审），同时支持对抗式架构评审与独立任务委派。

## 核心斜杠指令与自然语言入口

| 指令 | 典型自然语言触发 | 用途 |
|---|---|---|
| `/codex-review` | “用 Codex 做个 CR” / “让 Codex review 对比 main” | 三段式交互 CR：初审 → 交叉核验分流 → 同会话复审 |
| `/codex-recheck` | “让 Codex 复审刚才改的问题” / “把理由发给 Codex 复核” | 续接同一 Codex 会话做**范围锁定复审**（最多 3 轮硬熔断） |
| `/codex-adversarial` | “让 Codex 对抗式评审这个方案” | 质疑架构假设、竞态、回滚与失败边界，支持接 `recheck` 收敛 |
| `/codex` | “检查 Codex 配置” / “委派 Codex 查这个 Bug” / “查看后台任务” | 环境检查、任务委派（`codex-rescue`）、后台任务与 CR 会话管理 |

## 如何防止 CR 无限找问题不收敛（4 道收敛闸门）

1. **初审分级基线（Round 1）**：区分 `[P0]`/`[P1]`（阻塞性缺陷）与 `[P2]`（非阻塞建议），零阻塞项直接关闭会话快速退出。
2. **Antigravity 交叉核验（Triage）**：保留 Codex 原文，同时结合代码上下文分流“确认修复 / 上下文误报（申诉）/ 可选忽略”，默认先向用户确认再改代码。
3. **范围锁定复审（`recheck`）**：通过 `codex -a never exec -s read-only resume <session_id>` 精确续接初审会话，强制 Codex **只核销既有未闭环 `[P0]`/`[P1]` 项**，并**仅针对本轮修复改动行**检查是否新引入 `[P0]`/`[P1]` 回归；严禁扫描未改动代码或新增风格/重构/`[P2]` 意见。
4. **硬轮次熔断（Max Rounds = 3）**：Runner 在 `${CODEX_HOME:-~/.codex}/antigravity-plugin/reviews/` 持久化轮次计数（1 次初审 + 最多 2 次复审）。收到 `VERDICT: APPROVED` 自动收敛关闭；达到 `3/3` 轮后代码层硬拦截（exit code `2`），交由用户人工拍板。

## 前置依赖

- 本机已安装并登录 `codex` CLI（`codex --version` / `codex login status`）
- Node.js 18.18+（推荐 Node 20+）

首次使用可运行 `/codex setup` 检查连通性。
