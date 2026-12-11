<!-- Started by `21st init --design-context`, then filled in by hand: the scanner does not look inside apps/web. Keep in step with .21st/design.json. Do not run `--refresh`: it would overwrite these facts with an empty scan. -->

# Project Design Context

## Project

- Name: owentech-hr-intelligence
- Product type: B2B multi-tenant HR operations SaaS (South Africa): employee HR assistant chat with citations, HR request portal, company admin and OwenTech platform dashboards
- Stack: React 19, Vite 8, TypeScript 6, Tailwind CSS 4, React Router 8, npm workspaces (frontend in `apps/web`)
- Color mode: light
- Density: comfortable

## Sources

- Tokens: `apps/web/src/index.css` (`@theme`)
- Components: `apps/web/src/components/`
- Instructions: `CLAUDE.md`, `docs/architecture-decisions.md` (ADR-010), `.claude/agents/frontend-engineer.md`

## Tokens

- Brand: `brand-50` #eef6ff, `brand-100` #d9eaff, `brand-600` #1d5fd1, `brand-700` #184ea9, `brand-900` #102f63
- Neutrals: Tailwind `slate`
- Font: Inter

## Components

- Installed: `AppLayout`
- No shadcn, no `components.json`, no `@/` alias. 21st results are adapted into `apps/web/src/components/` as plain React + Tailwind (ADR-010).

## Constraints

### Must

- Use the brand tokens and Inter; add new tokens to `index.css`, not arbitrary values
- Import API types and Zod schemas from `packages/shared`
- Handle loading, empty, error, forbidden and over-quota states
- Responsive, labelled controls, keyboard access, visible focus, reduced motion
- Pass `npm run lint`, `npm run typecheck`, `npm test`
- Check the licence of any third-party component or template before use

### Avoid

- `dangerouslySetInnerHTML` / rendering model or document text as HTML
- UI deciding permissions, tenant or plan limits
- Server keys or non-`VITE_` env values in the browser
- Whole demo templates with fake data, vendor branding or upsell pages
- Sensitive data fields (ID numbers, bank, medical, disciplinary)

## Decisions

- None recorded yet. The visual direction (e.g. the Corbel-inspired look Owen liked) is decided after M2.
