# OwenTech HR Intelligence

AI-powered HR operations platform for South African companies (≈50–500 employees): a company-specific, source-cited HR assistant, HR request portal, usage controls and operations monitoring — multi-tenant SaaS.

> **Status:** Milestone 0 — repository, planning docs and Claude Code harness. No application code yet.

## Documents

| Doc | Purpose |
|---|---|
| [docs/spec/](docs/spec/) | Original PRD, technical spec and cost/workflow model (v0.2) |
| [docs/implementation-roadmap.md](docs/implementation-roadmap.md) | Milestones M1–M10 with exit criteria |
| [docs/architecture-decisions.md](docs/architecture-decisions.md) | Architecture decision records (ADRs) |
| [docs/threat-model.md](docs/threat-model.md) | Security threats, mitigations and tests |
| [docs/decisions-for-owen.md](docs/decisions-for-owen.md) | Open decisions and accounts to create |

## Planned stack

React + Vite + TypeScript + Tailwind · Node/Express + TypeScript · Supabase (Postgres, Auth, Storage, pgvector) · Drizzle ORM + SQL migrations · Claude API · Voyage embeddings · n8n (internal alerts only) · Resend · Render/Vercel.

## Working with Claude Code

See [CLAUDE.md](CLAUDE.md). Project slash commands: `/plan-feature`, `/implement-feature`, `/run-checks`, `/security-audit`, `/review-diff`, `/deploy-staging`, `/simulate-incident`, `/cost-report`, `/github`.

## Local setup (from M1 onwards)

```bash
cp .env.example .env   # then fill in dev/staging values locally
npm install
npm run dev
```
