# Claude Code setup (developer tooling)

These tools help **Claude Code build the product**. They are not part of the product that customers use.

## MCP servers (`.mcp.json`)

| Server             | Purpose                                                                       | Access                                            | Setup                                                                                                                                                                                                                                                                                                                         |
| ------------------ | ----------------------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `context7`         | Up-to-date library docs (React, Vite, Express, Supabase, Drizzle, Playwright) | Public docs                                       | Works without a key (rate-limited). Optional: add an `Authorization: Bearer ${CONTEXT7_API_KEY}` header after creating a key at context7.com.                                                                                                                                                                                 |
| `github`           | Read issues, PRs, branches, CI checks                                         | **Read-only endpoint**                            | Create a _fine-grained_ GitHub token with read-only access to this repo only. Set `GITHUB_PAT` in your shell profile (not in the repo).                                                                                                                                                                                       |
| `supabase-staging` | Inspect the dev/staging schema, logs, advisors, docs                          | **Read-only, dev project `oxvqblfwbmvklrkmbfmw`** | Project ref and `read_only=true` are set in `.mcp.json` (the ref is not secret). In a regular terminal run `claude /mcp`, pick `supabase-staging`, then Authenticate and log in to Supabase in the browser. Schema changes go through migrations in `database/`, never through MCP. **Never use the production project ref.** |

Playwright MCP (optional, from M5+): add only when UI exists; repeatable tests still live in `tests/e2e/` with normal Playwright.

There is intentionally **no n8n MCP** — the app calls a signed n8n webhook for internal alerts.

### Setting env vars in Git Bash

```bash
# Add to ~/.bashrc, then restart the terminal
export GITHUB_PAT="paste-token-here"
```

Start Claude Code from that terminal so it sees them. Approve each MCP server the first time Claude Code asks, after checking what it requests.

## Hooks (`.claude/settings.json` → `.claude/hooks/`)

| Hook                                    | What it does                                                                                                                                                                                                          |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PreToolUse `protect-sensitive-files`    | Denies reading/editing `.env*` (except `.env.example`), keys and credential files. Asks you to confirm DB resets/drops, force pushes, pushes to `main`, `git reset --hard`, recursive deletes and production deploys. |
| PostToolUse `format-changed-file`       | Runs Prettier on edited files (no-op until M1 installs Prettier).                                                                                                                                                     |
| PostToolUseFailure `log-tool-failure`   | Writes a redacted line to `.claude/logs/tool-failures.log` (git-ignored, never uploaded).                                                                                                                             |
| Stop `validate-before-stop`             | If code changed, runs `lint`, `typecheck`, `test`; blocks "done" on failure. Opt-out for docs-only work: `touch .claude/.skip-stop-checks`.                                                                           |
| SubagentStop `require-subagent-summary` | Project worker agents must end with their structured report.                                                                                                                                                          |

Hooks need **Git Bash** and **Node.js** on PATH (both installed). No `jq` required.

## Skills and agents

See `CLAUDE.md`. Skills live in `.claude/skills/<name>/SKILL.md`; agents in `.claude/agents/`.
