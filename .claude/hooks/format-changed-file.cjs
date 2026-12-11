// PostToolUse: run Prettier on the edited file if Prettier is installed. Never blocks.
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const EXT = /\.(ts|tsx|js|jsx|cjs|mjs|json|css|md|yml|yaml|html)$/i;

let raw = "";
process.stdin.on("data", (c) => (raw += c));
process.stdin.on("end", () => {
  try {
    const input = JSON.parse(raw);
    const file = (input.tool_input || {}).file_path;
    const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
    if (!file || !EXT.test(file) || /node_modules|[\\/]dist[\\/]/.test(file)) return;
    const bin = path.join(root, "node_modules", "prettier", "bin", "prettier.cjs");
    if (!fs.existsSync(bin)) return; // Prettier not installed yet (pre-M1)
    spawnSync(process.execPath, [bin, "--write", "--log-level", "warn", file], { cwd: root, timeout: 20000 });
  } catch {
    /* never block on formatting */
  }
});
