#!/usr/bin/env bash
# Stop: run lint/typecheck/unit tests when code changed; block completion on failure.
# Opt-out for docs-only tasks: touch .claude/.skip-stop-checks (delete it afterwards).
exec node "$(dirname "$0")/validate-before-stop.cjs"
