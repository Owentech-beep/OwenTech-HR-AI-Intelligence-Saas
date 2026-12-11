// Stop: if code changed, run lint, typecheck and unit tests before Claude reports completion.
// Exit 2 + stderr tells Claude to keep working. Opt-out: create .claude/.skip-stop-checks (git-ignored).
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const CODE = /\.(ts|tsx|js|jsx|cjs|mjs|sql|json)$/i;

let raw = "";
process.stdin.on("data", (c) => (raw += c));
process.stdin.on("end", () => {
  let input = {};
  try {
    input = JSON.parse(raw);
  } catch {}
  if (input.stop_hook_active) process.exit(0); // avoid infinite loops

  const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  if (fs.existsSync(path.join(root, ".claude", ".skip-stop-checks"))) process.exit(0);

  const pkgPath = path.join(root, "package.json");
  if (!fs.existsSync(pkgPath)) process.exit(0); // pre-M1: nothing to check
  let scripts = {};
  try {
    scripts = JSON.parse(fs.readFileSync(pkgPath, "utf8")).scripts || {};
  } catch {
    process.exit(0);
  }

  const status = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" });
  const changed = (status.stdout || "")
    .split("\n")
    .map((l) => l.slice(3).trim())
    .filter((f) => f && CODE.test(f) && !f.startsWith(".claude/"));
  if (changed.length === 0) process.exit(0);

  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  for (const s of ["lint", "typecheck", "test"]) {
    if (!scripts[s]) continue;
    const r = spawnSync(npm, ["run", s, "--silent"], {
      cwd: root,
      encoding: "utf8",
      shell: process.platform === "win32",
      timeout: 540000,
    });
    if (r.status !== 0) {
      const out = `${r.stdout || ""}\n${r.stderr || ""}`.trim().split("\n").slice(-40).join("\n");
      process.stderr.write(
        `Stop-check failed: \`npm run ${s}\` exited ${r.status}. Fix it before reporting completion ` +
          `(or explain why to Owen; docs-only opt-out: .claude/.skip-stop-checks).\n\n${out}\n`,
      );
      process.exit(2);
    }
  }
  process.exit(0);
});
