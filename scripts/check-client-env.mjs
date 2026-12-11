// Threat model T10: server secrets must never be exposed to the browser via VITE_ variables.
// Scans .env.example and web source for VITE_ names that look like server-only secrets.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const FORBIDDEN =
  /VITE_[A-Z0-9_]*(SERVICE_ROLE|SECRET|PRIVATE|PASSWORD|ANTHROPIC|VOYAGE|N8N|EMAIL_PROVIDER|DATABASE_URL|API_KEY)/;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|js|mjs|html)$/.test(name)) out.push(p);
  }
  return out;
}

const files = [".env.example", ...walk("apps/web")];
const problems = [];
for (const f of files) {
  readFileSync(f, "utf8")
    .split(/\r?\n/)
    .forEach((line, i) => {
      const m = line.match(FORBIDDEN);
      if (m) problems.push(`${f}:${i + 1}  ${m[0]}`);
    });
}

if (problems.length) {
  console.error("Server-only secret names exposed through VITE_ variables:\n" + problems.join("\n"));
  process.exit(1);
}
