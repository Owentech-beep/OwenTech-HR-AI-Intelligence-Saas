#!/usr/bin/env bash
# PreToolUse: block secret-file access, ask before destructive/production commands.
exec node "$(dirname "$0")/protect-sensitive-files.cjs"
