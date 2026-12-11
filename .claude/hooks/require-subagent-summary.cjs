// SubagentStop: project worker agents must end with a structured report.
const PROJECT_AGENTS = {
  "saas-security-reviewer": ["## Scope reviewed", "## High"],
  "backend-database-engineer": ["## Changed files", "## Tests run"],
  "ai-rag-engineer": ["## Changed files", "## Tests / evals run"],
  "frontend-engineer": ["## Changed files", "## Tests run"],
};

let raw = "";
process.stdin.on("data", (c) => (raw += c));
process.stdin.on("end", () => {
  let input = {};
  try {
    input = JSON.parse(raw);
  } catch {
    process.exit(0);
  }
  if (input.stop_hook_active) process.exit(0);
  const required = PROJECT_AGENTS[input.agent_type];
  if (!required) process.exit(0); // built-in / other agents: no requirement
  const msg = input.last_assistant_message || "";
  const missing = required.filter((h) => !msg.includes(h));
  if (missing.length) {
    process.stdout.write(
      JSON.stringify({
        decision: "block",
        reason: `Finish with the structured report from your agent definition. Missing sections: ${missing.join(", ")}.`,
      }),
    );
  }
  process.exit(0);
});
