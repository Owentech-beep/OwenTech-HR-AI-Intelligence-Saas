#!/usr/bin/env bash
# PostToolUse: format the edited file with Prettier (no-op until Prettier is installed).
exec node "$(dirname "$0")/format-changed-file.cjs"
