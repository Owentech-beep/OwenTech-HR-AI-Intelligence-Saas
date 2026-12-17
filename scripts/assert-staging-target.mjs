// M10: used by the staging GitHub workflows before they touch a database. Exits 1 unless the database URL in
// the named environment variable points at the STAGING project in deploy/staging.json (same rules as
// scripts/lib/project-fence.mjs). Prints the variable's name, never its value.
//
//   node scripts/assert-staging-target.mjs STAGING_DATABASE_URL
import { assertAllowedTarget, stagingRefFromConfig } from "./lib/project-fence.mjs";

const name = process.argv[2];
if (!name || !/^[A-Z][A-Z0-9_]*$/.test(name)) {
  console.error("assert-staging-target: give the name of the environment variable holding the database URL.");
  process.exit(1);
}
if (!process.env[name]) {
  console.error(`assert-staging-target: ${name} is not set (add it to the GitHub environment "staging").`);
  process.exit(1);
}
if (!stagingRefFromConfig()) {
  console.error(
    "assert-staging-target: deploy/staging.json has no staging project yet (supabaseUrl placeholder).",
  );
  process.exit(1);
}
try {
  // Only this URL is checked: no dev ref is given, so the only acceptable Supabase target is staging.
  const target = assertAllowedTarget({ MIGRATION_DATABASE_URL: process.env[name] }, { script: name });
  if (target !== "staging") throw new Error(`${name}: points at ${target}, not the staging project.`);
} catch (err) {
  console.error(`assert-staging-target: ${err.message.replace(/MIGRATION_DATABASE_URL/g, name)}`);
  process.exit(1);
}
process.stdout.write(`${name} points at the staging project.\n`);
