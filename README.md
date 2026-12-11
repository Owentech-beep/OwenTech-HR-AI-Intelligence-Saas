# OwenTech HR Intelligence

AI-powered HR operations platform for South African companies (≈50–500 employees): a company-specific, source-cited HR assistant, HR request portal, usage controls and operations monitoring — multi-tenant SaaS.

> **Status:** Milestone 1 — application skeleton (web + API + shared contracts), tests and CI. No product features yet.

## Documents

| Doc                                                              | Purpose                                                     |
| ---------------------------------------------------------------- | ----------------------------------------------------------- |
| [docs/spec/](docs/spec/)                                         | Original PRD, technical spec and cost/workflow model (v0.2) |
| [docs/implementation-roadmap.md](docs/implementation-roadmap.md) | Milestones M1–M10 with exit criteria                        |
| [docs/architecture-decisions.md](docs/architecture-decisions.md) | Architecture decision records (ADRs)                        |
| [docs/threat-model.md](docs/threat-model.md)                     | Security threats, mitigations and tests                     |
| [docs/decisions-for-owen.md](docs/decisions-for-owen.md)         | Open decisions and accounts to create                       |

## Planned stack

React + Vite + TypeScript + Tailwind · Node/Express + TypeScript · Supabase (Postgres, Auth, Storage, pgvector) · Drizzle ORM + SQL migrations · Claude API · Voyage embeddings · n8n (internal alerts only) · Resend · Render/Vercel.

## Working with Claude Code

See [CLAUDE.md](CLAUDE.md). Project slash commands: `/plan-feature`, `/implement-feature`, `/run-checks`, `/security-audit`, `/review-diff`, `/deploy-staging`, `/simulate-incident`, `/cost-report`, `/github`.

## Local setup

Requires Node.js 22+ (and Git Bash on Windows).

```bash
cp .env.example .env   # then fill in dev/staging values locally (never commit .env)
npm install
npm run dev            # API → http://localhost:3000   web → http://localhost:5173
```

| Command             | What it does                                                |
| ------------------- | ----------------------------------------------------------- |
| `npm run dev`       | Start API and web together with live reload                 |
| `npm test`          | Unit + API tests (no network, no database)                  |
| `npm run lint`      | ESLint + check that no server secret is exposed via `VITE_` |
| `npm run typecheck` | TypeScript checks for all workspaces                        |
| `npm run format`    | Format everything with Prettier                             |
| `npm run build`     | Production build (`apps/api/dist`, `apps/web/dist`)         |

## Repository layout

```text
apps/api          Express + TypeScript API (/api/v1)
apps/web          React + Vite + Tailwind web app
packages/shared   Zod schemas and types shared by API and web
docs/             Spec, roadmap, ADRs, threat model
.claude/          Claude Code skills, agents and hooks
.github/          CI workflow
```
