#!/usr/bin/env bash
# SubagentStop: require the structured summary (changed files, tests, risks) from project workers.
exec node "$(dirname "$0")/require-subagent-summary.cjs"
