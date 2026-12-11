// PostToolUseFailure: append a redacted one-line record to .claude/logs/tool-failures.log (git-ignored).
// Logs tool name + truncated, redacted error only — never tool input, never uploaded anywhere.
const fs = require("fs");
const path = require("path");

const REDACT = [
  [/(sk-[A-Za-z0-9_-]{8,})/g, "[REDACTED_KEY]"],
  [/(Bearer\s+)[A-Za-z0-9._~+\/=-]+/gi, "$1[REDACTED]"],
  [/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[REDACTED_JWT]"],
  [/((?:api[_-]?key|secret|password|token|service_role)[^\s:=]*\s*[:=]\s*)\S+/gi, "$1[REDACTED]"],
  [/postgres(?:ql)?:\/\/[^\s]+/gi, "postgres://[REDACTED]"],
  [/[\w.+-]+@[\w-]+\.[\w.]+/g, "[EMAIL]"],
];

let raw = "";
process.stdin.on("data", (c) => (raw += c));
process.stdin.on("end", () => {
  try {
    const input = JSON.parse(raw);
    let err = input.error ?? input.tool_response ?? "";
    if (typeof err !== "string") err = JSON.stringify(err);
    for (const [re, rep] of REDACT) err = err.replace(re, rep);
    err = err.replace(/\s+/g, " ").slice(0, 500);
    const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
    const dir = path.join(root, ".claude", "logs");
    fs.mkdirSync(dir, { recursive: true });
    const line = `${new Date().toISOString()}\t${input.tool_name || "?"}\t${err}\n`;
    fs.appendFileSync(path.join(dir, "tool-failures.log"), line);
  } catch {
    /* logging must never break the session */
  }
});
