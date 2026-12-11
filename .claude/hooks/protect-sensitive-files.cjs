// PreToolUse guard: deny access to secret files; ask before destructive / production commands.
// Reads hook JSON on stdin, writes a permission decision JSON on stdout. Exit 0 always.
const path = require("path");

const SECRET_FILE = [
  /^\.env(\..+)?$/i, // .env, .env.local, .env.production … (but see allow below)
  /\.(pem|key|p12|pfx)$/i,
  /^credentials.*\.json$/i,
  /^service-account.*\.json$/i,
];
const SECRET_DIR = /(^|[\\/])secrets[\\/]/i;
const ALLOWED_FILE = /^\.env\.example$/i;

// .env referenced inside a shell command (not .env.example)
const ENV_IN_CMD = /(^|[\s'"`=<>|;:(\\/])\.env(?!\.example)(\.[\w-]+)?(?![\w.-])/i;
const SAFE_CMD = /^\s*git\s+(check-ignore|status|diff --stat)\b/;

const ASK_RULES = [
  [
    /\b(supabase\s+db\s+reset|db:reset|migrate\s+reset|drizzle-kit\s+(drop|push))\b/i,
    "database reset/drop/push",
  ],
  [/\b(drop\s+(table|schema|database)|truncate\s+table|truncate\s+\w+)\b/i, "destructive SQL"],
  [/\bdelete\s+from\b(?![\s\S]*\bwhere\b)/i, "DELETE without WHERE"],
  [/\bgit\s+push\b[\s\S]*(--force|--force-with-lease|\s-f\b)/i, "force push"],
  [/\bgit\s+push\b[\s\S]*\b(main|master)\b/i, "push to main"],
  [/\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f)/i, "discarding local work"],
  // GitHub CLI: Owen merges PRs and owns repo settings, secrets and releases.
  [/\bgh(\.exe)?["']?\s+pr\s+merge\b/i, "merging a pull request (Owen merges)"],
  [/\bgh(\.exe)?["']?\s+repo\s+(delete|archive|rename|edit)\b/i, "changing or deleting the repository"],
  [/\bgh(\.exe)?["']?\s+(secret|variable)\s+(set|delete|remove)\b/i, "changing GitHub secrets/variables"],
  [/\bgh(\.exe)?["']?\s+release\s+(create|delete|edit)\b/i, "publishing a release"],
  [
    /\bgh(\.exe)?["']?\s+api\b[\s\S]*(-X|--method)\s*(DELETE|PUT|PATCH)\b/i,
    "write/delete via the GitHub API",
  ],
  [/\bgh(\.exe)?["']?\s+(pr|issue)\s+(close|delete)\b/i, "closing/deleting a PR or issue"],
  [/\brm\s+-[a-z]*r[a-z]*\b|\brm\s+-[a-z]*f[a-z]*r/i, "recursive delete"],
  [/\bRemove-Item\b[\s\S]*-Recurse/i, "recursive delete"],
  [
    /\b(vercel\b[\s\S]*--prod|render\b[\s\S]*deploy|deploy[\s\S]*\bprod(uction)?\b|\bprod(uction)?\b[\s\S]*deploy)/i,
    "production deployment",
  ],
];

function respond(decision, reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: decision,
        permissionDecisionReason: reason,
      },
    }),
  );
  process.exit(0);
}

let raw = "";
process.stdin.on("data", (c) => (raw += c));
process.stdin.on("end", () => {
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    process.exit(0);
  }
  const tool = input.tool_name || "";
  const ti = input.tool_input || {};

  // File tools
  const filePath = ti.file_path || ti.notebook_path || ti.path || "";
  if (filePath && /^(Read|Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) {
    const base = path.basename(filePath);
    if (!ALLOWED_FILE.test(base) && (SECRET_FILE.some((r) => r.test(base)) || SECRET_DIR.test(filePath))) {
      respond(
        "deny",
        `Blocked by project hook: '${base}' may contain secrets. Owen edits secret files manually; use .env.example for placeholders.`,
      );
    }
  }

  // Shell tools
  const cmd = ti.command || "";
  if (cmd && /^(Bash|PowerShell)$/.test(tool)) {
    if (!SAFE_CMD.test(cmd) && ENV_IN_CMD.test(cmd)) {
      respond(
        "deny",
        "Blocked by project hook: commands must not read or modify .env files (secrets). Use .env.example.",
      );
    }
    for (const [re, label] of ASK_RULES) {
      if (re.test(cmd))
        respond("ask", `Project safety hook: this looks like a ${label}. Owen must confirm explicitly.`);
    }
  }
  process.exit(0);
});
