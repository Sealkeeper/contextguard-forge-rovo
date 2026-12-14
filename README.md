# ContextGuard — Cross-Product Incident Context Graph & Safe-Rollback Rovo Agent

[![ContextGuard CI](https://github.com/Sealkeeper/contextguard-forge-rovo/actions/workflows/ci.yml/badge.svg)](https://github.com/Sealkeeper/contextguard-forge-rovo/actions/workflows/ci.yml)
[![Live Interactive Console](https://img.shields.io/badge/Live_Demo-Interactive_Console-2563eb)](https://sealkeeper.github.io/contextguard-forge-rovo/)
[![Watch 2.5-min HD Video](https://img.shields.io/badge/HD_Video-Watch_2.5--min_Walkthrough-10b981)](https://sealkeeper.github.io/contextguard-forge-rovo/demo.html)

- **Live Zero-Login Interactive Console:** https://sealkeeper.github.io/contextguard-forge-rovo/
- **Watch 2.5-min Narrated HD Video:** https://sealkeeper.github.io/contextguard-forge-rovo/demo.html (direct MP4: `docs/contextguard_demo.mp4`)
- **Codegeist 2026 Track:** **Apps for Software Teams** · **Bonus Prize:** **Best Agents (Rovo / Assignable Agents)**
- **Forge Modules (`nodejs22.x`):** `rovo:agent` (`contextguard-agent`) + 4 typed `action` modules (`analyze-incident-context`, `score-blast-radius`, `generate-safe-rollback`, `post-incident-brief`) + `jira:issuePanel` + `confluence:contentBylineItem`

ContextGuard turns fragmented cross-product incident artifacts—**Jira incidents & epics**, **Confluence runbooks, postmortems & ADRs**, **Bitbucket pull request diffs & SQL migrations**, and **downstream service topology**—into a deterministic **Causal Context Graph**, a transparent **0–100 Blast-Radius Risk Score**, and an executable **Safe-Rollback Runbook** that **automatically blocks destructive database schema rollbacks** before they trigger a secondary outage.

---

## Why ContextGuard?

During a SEV-1 outage, engineers rarely fail because they cannot write code—they fail because critical context is scattered across Jira tickets, months-old Confluence postmortems, Bitbucket SQL migrations, and downstream service ownership maps. Blindly running `git revert` or `migrate:down` against an irreversible schema change (`DROP COLUMN`, `DROP TABLE`, `TRUNCATE`, or non-concurrent index rebuilds) turns a localized regression into catastrophic data loss.

ContextGuard solves this directly inside Jira, Confluence, and Rovo:
- **Build with context:** Fuses multi-product signals with evidence-based link confidence scoring, elementary directed cycle detection, and critical-path ranking.
- **Ship (and roll back) with confidence:** Computes auditable `LOW / MEDIUM / HIGH / CRITICAL` risk tiers and enforces hard safety guardrails that halt destructive down-migrations while providing immediate feature-flag containment and DBA-gated expand-contract forward-fix steps.
- **Zero paid LLM dependency:** Runs natively on Atlassian Rovo Agent (`rovo:agent` + `action` modules) with a 100% deterministic Node 22 engine—no external API keys or Forge LLM billing required.

---

## Architecture

```mermaid
flowchart LR
    subgraph Atlassian["Atlassian Cloud Ecosystem"]
        J["Jira Cloud\n(Incidents, Epics, Links)"]
        C["Confluence Cloud\n(Runbooks, Postmortems, ADRs)"]
        B["Bitbucket / Git\n(PR Diffs, Hotspots, SQL DDL)"]
        T["Service Topology\n(Tier-0/1/2 SLO & Burn Rates)"]
    end

    subgraph Forge["ContextGuard Forge App (nodejs22.x)"]
        G["contextGraph.mjs\nCausal Graph + DFS Cycle Breaker\n+ Critical Path Ranking"]
        R["blastRadius.mjs\nDeterministic 0-100 Risk Engine\n+ SQL DDL Safety Analyzer"]
        P["rollbackPlanner.mjs\nSafe-Rollback Runbook Generator\n+ Destructive DDL Blocker"]
        A["rovoActions.mjs\nDual-Mode Live REST / Offline Engine"]
    end

    subgraph Surfaces["User & Agent Surfaces"]
        RA["Rovo Agent\n(rovo:agent + 4 actions)"]
        JP["Jira Issue Panel\n(jira:issuePanel)"]
        CB["Confluence Byline\n(confluence:contentBylineItem)"]
        WEB["Zero-Login Interactive Console\n(docs/index.html)"]
    end

    J --> A
    C --> A
    B --> A
    T --> A
    A --> G --> R --> P
    P --> RA
    P --> JP
    P --> CB
    P -.-> WEB
```

---

## Atlassian Forge Manifest Inventory (`manifest.yml`)

| Forge Module | Key | Verb / Role | Handler / Resource | Purpose |
|---|---|---|---|---|
| `rovo:agent` | `contextguard-agent` | Conversational Agent | Actions below | SRE & release-safety Rovo teammate inside Jira and Confluence |
| `action` | `analyze-incident-context` | `GET` | `index.rovoAnalyzeContext` | Builds causal context graph with cycle detection & critical path ranking |
| `action` | `score-blast-radius` | `GET` | `index.rovoScoreBlastRadius` | Computes deterministic 0–100 blast-radius score (`LOW`/`MEDIUM`/`HIGH`/`CRITICAL`) |
| `action` | `generate-safe-rollback` | `GET` | `index.rovoGenerateSafeRollback` | Emits executable Safe-Rollback Runbook & blocks destructive SQL rollbacks |
| `action` | `post-incident-brief` | `CREATE` | `index.rovoPostIncidentBrief` | Formats and posts an Atlassian Document Format (ADF) safety brief to Jira |
| `jira:issuePanel` | `contextguard-jira-panel` | Custom UI Panel | `index.jiraPanelResolver` + `panel-ui` | Inline incident risk tier, guardrails, and containment command in Jira issues |
| `confluence:contentBylineItem` | `contextguard-confluence-byline` | Custom UI Byline | `index.confluenceBylineResolver` + `panel-ui` | Surfaces linked active incidents & rollback gate status on Confluence runbooks |

### Minimal Scopes (`permissions.scopes`)
- `read:jira-work` — Read Jira incidents, epics, links, and components
- `write:jira-work` — Post structured ADF incident context briefs as Jira comments
- `read:confluence-content.summary`, `read:confluence-content.all`, `read:confluence-space.summary` — Discover related runbooks, postmortems, and ADRs
- `storage:app` — Persist app-scoped guardrail configurations

---

## Built-In Enterprise Incident Scenarios

ContextGuard operates in **dual mode**: live Jira/Confluence Cloud REST ingestion when installed on a live Atlassian site, plus three built-in high-fidelity enterprise incident scenarios for instant sandbox evaluation and offline verification:

| Scenario Key | Incident Summary | Risk Score & Tier | Cycle Detected? | Rollback Gate Decision |
|---|---|---|---|---|
| `INV-2194` | Inventory write lock contention & `DROP COLUMN legacy_sku_code` + non-concurrent index rebuild | **92 / 100 (`CRITICAL`)** | Yes (1 cycle broken) | **BLOCKED (`BLOCKED_DESTRUCTIVE_SCHEMA`)** — Halts `migrate:down` & blind `git revert`; enforces feature-flag containment + DBA expand-contract forward-fix |
| `PAY-4821` | Checkout payment authorization p99 latency storm (>8.4s) across 2 Tier-0 services | **58 / 100 (`HIGH`)** | No (Acyclic DAG) | **SAFE (`FEATURE_FLAG_FIRST_THEN_REVERT`)** — Additive nullable column verified safe; degrades `ff.payments.adaptive_retry_v2` then reverts commit & K8s deployment |
| `GW-7703` | Edge API Gateway 401 surge after strict JWT audience claim drift | **37 / 100 (`MEDIUM`)** | No (Acyclic DAG) | **SAFE (`FEATURE_FLAG_FIRST_THEN_REVERT`)** — Switches `ff.gateway.strict_aud_enforcement` to `audit-only` + executes `helm rollback` |

---

## Quick Start & Verification (< 10 Seconds, Node 22+)

Zero third-party packages are required to run the core engine, CLI demo, unit tests, and static verification:

```bash
# 1. Run all 34 native Node 22 unit & E2E tests (100% PASS)
node --test test/*.test.mjs

# 2. Verify Forge manifest.yml schema & inline HTML/JS syntax (0 errors)
node scripts/verify_static.mjs

# 3. Run the 1-second offline CLI demo (Markdown or JSON)
node src/cli_demo.mjs --scenario=INV-2194
node src/cli_demo.mjs --scenario=PAY-4821
node src/cli_demo.mjs --scenario=ALL --format=json
```

### Zero-Login Interactive Browser Showcase
Open [`docs/index.html`](docs/index.html) directly in any browser (no Jira login or server required) to explore:
- Interactive SVG cross-product Causal Context Graph with critical-path highlighting and cyclic dependency alerts
- Live environment risk-tier recalibration (`production` / `canary` / `staging`)
- One-click simulated Rovo Agent 4-action execution trace & Jira ADF brief preview
- Interactive pre-flight safety checklist & Markdown Runbook `.md` export

---

## Deploy to a Free Atlassian Developer Site (3 Minutes)

1. **Create a free Atlassian Cloud Developer Site** at [developer.atlassian.com/cloud](https://developer.atlassian.com/cloud/).
2. **Install the Forge CLI & optional live runtime SDK:**
   ```bash
   npm install -g @forge/cli
   npm install @forge/api
   ```
3. **Authenticate, register, deploy, and install:**
   ```bash
   forge login
   forge register
   forge deploy
   forge install --product jira
   forge install --product confluence
   ```
4. **Generate a Judge Installation Link:**
   In the [Atlassian Developer Console](https://developer.atlassian.com/console/myapps/), select **ContextGuard** → **Distribution** → **Sharing** → enable sharing and copy the installation link.

---

## Repository Layout

```text
app/
├── manifest.yml                 # Official Atlassian Forge manifest (nodejs22.x)
├── package.json                 # Pure ESM Node 22 manifest (zero heavy dependencies)
├── README.md                    # Documentation & architecture guide
├── docs/
│   └── index.html               # Zero-login interactive engineering console
├── static/panel/
│   ├── index.html               # Forge Custom UI panel for Jira & Confluence
│   └── icon.svg                 # ContextGuard vector shield icon
├── scripts/
│   └── verify_static.mjs        # Zero-GPU Forge manifest & HTML/JS static verifier
├── src/
│   ├── index.mjs                # Forge handler export entry point (6 handlers)
│   ├── rovoActions.mjs          # 4 Rovo Actions + 2 UI Resolvers (live & offline dual mode)
│   ├── contextGraph.mjs         # Causal Context Graph, DFS cycle breaker & critical paths
│   ├── blastRadius.mjs          # Deterministic 0-100 risk scoring & SQL DDL analyzer
│   ├── rollbackPlanner.mjs      # Safe-Rollback Runbook & destructive DDL blocker
│   ├── datasets.mjs             # High-fidelity synthetic enterprise incident datasets
│   └── cli_demo.mjs             # 1-second CLI Markdown/JSON incident report generator
└── test/                        # 34 native `node --test` unit, schema & E2E tests
```

## License

MIT
