/**
 * Writes render.yaml (the Render Blueprint for STAGING) from deploy/staging.json and the web app's security
 * headers. See scripts/deploy/render-blueprint.ts.
 *
 *   npm run render:blueprint            regenerate render.yaml
 *   npm run render:blueprint -- --check exit 1 if render.yaml is out of date (no changes made)
 *   add --ready                         also exit 1 while deploy/staging.json holds placeholders (deploy workflow)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { placeholdersIn, renderBlueprint, stagingConfigSchema } from "./deploy/render-blueprint";

const root = join(import.meta.dirname, "..", "..", "..");
const configPath = join(root, "deploy", "staging.json");
const outPath = join(root, "render.yaml");

const args = process.argv.slice(2);
const unknown = args.filter((a) => a !== "--check" && a !== "--ready");
if (unknown.length) {
  console.error(`render:blueprint: unknown argument(s): ${unknown.join(", ")}. Supported: --check, --ready`);
  process.exit(1);
}

const parsed = stagingConfigSchema.safeParse(JSON.parse(readFileSync(configPath, "utf8")));
if (!parsed.success) {
  console.error(`render:blueprint: deploy/staging.json is invalid:\n${formatIssues(parsed.error.issues)}`);
  process.exit(1);
}
const yaml = renderBlueprint(parsed.data);

if (args.includes("--check")) {
  let current = "";
  try {
    current = readFileSync(outPath, "utf8").replace(/\r\n/g, "\n");
  } catch {
    // missing file: reported below as out of date
  }
  if (current !== yaml) {
    console.error("render:blueprint: render.yaml is out of date. Run `npm run render:blueprint`.");
    process.exit(1);
  }
  process.stdout.write("render.yaml is up to date." + "\n");
} else {
  writeFileSync(outPath, yaml);
  process.stdout.write("Wrote render.yaml." + "\n");
}

const pending = placeholdersIn(parsed.data);
if (pending.length && args.includes("--ready")) {
  console.error(`render:blueprint: deploy/staging.json still has placeholders: ${pending.join(", ")}.`);
  process.exit(1);
}
if (pending.length) {
  process.stdout.write(
    `Still to fill in deploy/staging.json before the first deploy: ${pending.join(", ")}.` + "\n",
  );
}

function formatIssues(issues: { path: PropertyKey[]; message: string }[]): string {
  return issues.map((i) => `  - ${i.path.join(".") || "(file)"}: ${i.message}`).join("\n");
}
