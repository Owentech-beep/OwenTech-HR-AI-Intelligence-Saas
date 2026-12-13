# UI: Fernly design system

Status: **built on `feat/ui-fernly-design` (2026-12-13)**, before M5. Owen asked for the whole SaaS — public
site, pricing and sign-in included — to use the "Fernly — Project Management Dashboard" component (Code and
Chill, 21st.dev). This replaces the earlier Corbel direction.

## How the component was used

The Fernly source is one ~2,000-line demo file full of sample projects, names and an upgrade page. We did **not**
paste it in. We split its look and motion into small in-repo pieces (`apps/web/src/components/ui/`) and built our
real pages from them. No shadcn (ADR-010), no Fernly name or sample data, no upsell screens.

| Fernly piece                     | Where it lives now                    | Used for                                           |
| -------------------------------- | ------------------------------------- | -------------------------------------------------- |
| Colour tokens, fy-\* classes     | `src/index.css`                       | Every page; light and dark themes                  |
| Sidebar + sliding rail, top bar  | `ui/AppShell.tsx`, `ui/navigation.ts` | Signed-in app shell                                |
| Phone tab bar + "More" sheet     | `ui/AppShell.tsx`                     | Signed-in app on phones                            |
| Stat cards with count-up         | `ui/StatCard.tsx`                     | Home dashboard, Documents                          |
| Half-ring gauge                  | `ui/Gauge.tsx`                        | Home: knowledge-base readiness (M7: plan usage)    |
| Segmented control                | `ui/Segmented.tsx`                    | Help topics, theme choice on My account            |
| Magnetic buttons, letter-rise h1 | `ui/MagneticButton.tsx`, `PageHeader` | Landing hero, page titles                          |
| Swirl / hero panels              | `fy-swirl`, `fy-hero`                 | Landing, pricing (featured plan), auth panel, Home |
| Locked-view sketches             | `pages/ComingSoonPage.tsx`            | /assistant (M5), /requests (M6), /usage (M7)       |
| Kanban board                     | sketch only for now                   | M6 HR request queue                                |

## Pages

- **Public** (`PublicLayout`): `/` landing for visitors (hero, features, how it works, safety, pricing, FAQ),
  `/pricing`, not-found.
- **Sign-in** (`AuthLayout`, split card + brand panel): `/sign-in`, `/auth/confirm`, `/accept-invitation`.
- **App** (`AppShell`): `/` dashboard when signed in, `/documents`, `/me` (with Appearance), `/help`, and
  coming-soon pages. Pages load on first visit (code-split).

## Pricing comes from the database

The pricing section calls a new public endpoint, `GET /api/v1/plans`. It reads `plan_catalog` as `app_api` with
no company or user set (`withPublic`), returns the newest current version of each non-retired plan, cheapest
first, and is cacheable for 5 minutes. Prices are decimal strings (never floats) and are shown as e.g. `R2,999`.
Changing a price is a database change, not a deploy. While plans are `draft` the page says "Launch pricing —
confirmed in your proposal". Plan descriptions (what each tier includes) are UI copy from PRD §10. Enterprise is
shown as "Talk to us" with no price.

The "Talk to us" buttons only appear when `VITE_SALES_CONTACT_URL` is set (an `https://` or `mailto:` link). It is
empty by default, because we do not invent contact details.

## Theme

Light by default; dark is a choice saved on the device (`owentech.theme` in localStorage), applied to `<html>`
before the first render. Text on the deep-green panels uses the `on-deep*` tokens, which are the same in both themes.

## Copy rules

- Never claim "POPIA compliant" or any certification. We say "with the POPIA principles in mind".
- The assistant "gives information from your company's documents", "never makes HR decisions", "not legal advice".
- No sample people, companies or numbers anywhere in the product UI. The landing hero's chat is labelled "Example".

## Open items

- **Licence:** the Fernly component's commercial-use terms are unverified (the Code and Chill licence page only
  partly loaded). Owen to confirm before launch.
- **Bundle size:** the core bundle is ~1 MB (~300 KB gzipped), mostly React, Supabase, Zod and Motion. Worth a
  look before launch, not urgent.
- Set `VITE_SALES_CONTACT_URL` when there is a sales inbox or booking page.
