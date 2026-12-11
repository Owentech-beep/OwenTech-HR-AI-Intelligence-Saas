#!/usr/bin/env bash
# PostToolUseFailure: record redacted failure metadata locally (.claude/logs, git-ignored).
exec node "$(dirname "$0")/log-tool-failure.cjs"
