---
name: github
description: Safe Git and GitHub workflow for OwenTech HR Intelligence — status, start a branch, commit, push, open a pull request, check CI, sync with main. Owen invokes it as /github <action>.
argument-hint: <status | branch <name> | commit [message] | push | pr | checks | sync>
disable-model-invocation: true
---

# /github

**Input:** `$ARGUMENTS` — an action, optionally followed by details. With no action, run `status`.

Repository: `https://github.com/Owentech-beep/OwenTech-HR-AI-Intelligence-Saas` (remote `origin`, default branch `main`).

## Ground rules (always)

- `main` holds reviewed work only. **Never commit or push directly to `main`**; all changes go through a feature branch and a pull request.
- Never force-push, never rewrite pushed history, never merge a pull request — Owen merges on GitHub after reviewing.
- Never stage `.env` or any secret file. Before every commit, scan the staged diff for keys (`sb_secret_`, `sb_publishable_`, `sk-ant-`, `eyJ…` JWTs, `ghp_`/`github_pat_`, `postgresql://user:pass@`). If anything matches, stop and tell Owen.
- Branch names: `feat/<short-name>`, `fix/<short-name>`, `docs/<short-name>`, `setup/<short-name>` — lowercase, hyphens.
- Commit messages: short imperative summary line, blank line, then what/why. End with the attribution line required by the current session instructions, if any.
- Explain each step in plain language; show Git Bash commands Owen could run himself.
- The GitHub CLI (`gh`) is installed and logged in as `Owentech-beep`. If `gh` is not on PATH in the shell, call it as `"/c/Program Files/GitHub CLI/gh.exe"`. Use it to create/update PRs and read checks and review comments only. **Never** `gh pr merge`, `gh repo delete/edit`, `gh secret set`, `gh release create` or write via `gh api` — the guard hook asks Owen for these and `settings.json` denies merge/delete.

## Actions

### `status`

1. `git fetch origin --prune`
2. `git status -sb`, current branch, ahead/behind vs its upstream and vs `origin/main`.
3. `git log --oneline -5`
4. Report: branch, uncommitted files, unpushed commits, whether `main` has moved on.

### `branch <name>`

1. Refuse if there are uncommitted changes — suggest `commit` first.
2. `git switch main && git pull --ff-only origin main`
3. `git switch -c <prefix>/<name>` (add `feat/` if no prefix given).

### `commit [message]`

1. Refuse on `main` — suggest `branch` first.
2. `git status --short`; show Owen what will be committed. Stage specific files (`git add <paths>`), not blind `git add -A`, unless every file is clearly intended.
3. Run the secret scan on `git diff --cached`.
4. If code changed and scripts exist, run `/run-checks` (default scope); stop on failure.
5. Commit with the given message, or propose one from the diff.

### `push`

1. Refuse on `main`.
2. Show unpushed commits: `git log --oneline @{u}..HEAD` (or all branch commits if no upstream).
3. `git push -u origin <branch>`
4. Give the PR link: `https://github.com/Owentech-beep/OwenTech-HR-AI-Intelligence-Saas/compare/main...<branch>?expand=1`

### `pr`

1. Ensure the branch is pushed (run `push` steps if not).
2. Draft the pull request: title, summary of changes, how it was tested (real commands + results), risks, roadmap milestone, checklist (tenant isolation, secrets, tests).
3. If a PR already exists for the branch (`gh pr view --json url,state`), update its description with `gh pr edit --body-file <file>` instead of opening a second one.
4. Otherwise create it against `main`: `gh pr create --base main --head <branch> --title "<title>" --body-file <file>` (write the body to a temp file; end it with the attribution line required by the current session instructions, if any).
5. Give Owen the PR URL. Do not merge — Owen reviews and merges on GitHub.

### `checks`

1. `gh pr checks` for the current branch's PR (or `gh run list --branch <branch> --limit 5`).
2. For a failure: `gh run view <run-id> --log-failed`, summarise the failing job and suggest the fix (do not push a fix without Owen's OK).
3. Review comments: `gh pr view --comments`. Summarise them for Owen.

### `sync`

1. Refuse if there are uncommitted changes.
2. `git fetch origin` then `git merge origin/main` into the current branch (no rebase of pushed branches).
3. On conflicts: list the files, explain each conflict, and resolve only with Owen's agreement.

## Output format

Short report: what was run, result of each command (✅/❌), current branch state, and the next suggested `/github` action.

## Stop condition

Stop after the requested action, or at the first refusal/failure — explain it rather than working around a rule.
