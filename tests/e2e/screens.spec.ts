import type { Locator, Page } from "@playwright/test";
import { PEOPLE } from "./support/fixture";
import { expect, expectAccessible, test } from "./support/guards";
import { signIn } from "./support/session";

/**
 * M9 step 5: the web app's security headers, accessibility of the screens the journeys don't reach, keyboard-only
 * use of the main flows, and reduced motion. Runs after journeys.spec.ts (files run in name order, one worker),
 * against the same synthetic E2E company. Never submits the sign-in form: that would send a real email.
 */

async function settled(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
}

/** Presses Tab until `target` has focus (at most `max` presses); fails if keyboard focus never gets there. */
async function tabTo(page: Page, target: Locator, max = 40) {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
    await page.keyboard.press("Tab");
  }
  await expect(target, "reachable with the Tab key").toBeFocused();
}

/** The focused element (or the box drawn around it) shows a visible focus indicator: an outline or a ring. */
async function expectVisibleFocus(target: Locator, indicator: Locator = target) {
  await expect(target).toBeFocused();
  const style = await indicator.evaluate((el) => {
    const s = getComputedStyle(el);
    return { outline: s.outlineStyle !== "none" && s.outlineWidth !== "0px", shadow: s.boxShadow };
  });
  expect(style.outline || style.shadow !== "none", "visible focus indicator").toBe(true);
}

test.describe("security headers (built app)", () => {
  test("every page is served with the CSP and hardening headers", async ({ request }) => {
    for (const path of ["/", "/sign-in", "/assistant"]) {
      const res = await request.get(path);
      expect(res.status()).toBe(200);
      const csp = res.headers()["content-security-policy"] ?? "";
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).not.toContain("unsafe-inline");
      expect(res.headers()["x-content-type-options"]).toBe("nosniff");
      expect(res.headers()["x-frame-options"]).toBe("DENY");
    }
  });

  test("an injected inline script is blocked (threat T17)", async ({ page, cspViolations }) => {
    await settled(page, "/sign-in");
    const ran = await page.evaluate(async () => {
      const w = window as unknown as { __injected?: boolean };
      const s = document.createElement("script");
      s.textContent = "window.__injected = true";
      document.head.append(s);
      await new Promise((r) => setTimeout(r, 100));
      return w.__injected === true;
    });
    expect(ran).toBe(false);
    await expect.poll(() => cspViolations.length).toBeGreaterThan(0);
    expect(cspViolations.map((v) => v.text)).toEqual([expect.stringMatching(/inline script/i)]);
    cspViolations.length = 0; // expected: this test caused them on purpose
  });
});

test.describe("accessibility of the remaining screens", () => {
  test("public pages: landing, pricing, sign-in and not found", async ({ page }) => {
    for (const [path, name] of [
      ["/", "Landing"],
      ["/pricing", "Pricing"],
      ["/sign-in", "Sign in"],
      ["/no-such-page", "Not found"],
    ] as const) {
      await settled(page, path);
      await expectAccessible(page, name);
    }
  });

  test("signed-in pages: home, assistant, requests, usage, account, help", async ({ page }) => {
    await signIn(page, PEOPLE.admin, "/");
    for (const [path, name] of [
      ["/", "Home (company admin)"],
      ["/assistant", "Assistant, new conversation"],
      ["/requests", "HR requests list"],
      ["/requests/new", "New HR request, empty"],
      ["/usage", "Usage"],
      ["/me", "Your account"],
      ["/help", "Help"],
    ] as const) {
      await settled(page, path);
      await expectAccessible(page, name);
    }
  });
});

test.describe("keyboard only", () => {
  test("sign-in: the email box and the button are reachable and show focus", async ({ page }) => {
    await settled(page, "/sign-in");
    const email = page.getByLabel("Work email");
    await tabTo(page, email);
    await expectVisibleFocus(email);
    await page.keyboard.type("someone@example.com");
    const submit = page.getByRole("button", { name: "Email me a sign-in link" });
    await tabTo(page, submit, 5);
    await expectVisibleFocus(submit);
    // Not pressed: it would send a real sign-in email.
  });

  test("skip link, account menu, and asking a question then raising an HR request", async ({ page }) => {
    await signIn(page, PEOPLE.hr, "/assistant");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload();
    await expect(page.getByRole("button", { name: /^Account menu for/ })).toBeVisible();

    // The first Tab reaches "Skip to content"; following it moves keyboard focus into the page.
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to content" });
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => !!document.activeElement?.closest("#main"))).toBe(true);

    // Account menu: Enter opens it with focus inside, Escape closes it and gives focus back.
    const menuButton = page.getByRole("button", { name: /^Account menu for/ });
    await menuButton.focus();
    await page.keyboard.press("Enter");
    await expect(menuButton).toHaveAttribute("aria-expanded", "true");
    const menuId = (await menuButton.getAttribute("aria-controls")) ?? "";
    expect(
      await page.evaluate((id) => !!document.getElementById(id)?.contains(document.activeElement), menuId),
    ).toBe(true);
    await page.keyboard.press("Escape");
    await expect(menuButton).toHaveAttribute("aria-expanded", "false");
    await expect(menuButton).toBeFocused();

    // Ask with the keyboard (Enter sends). No policy covers this, so the assistant offers an HR request.
    const box = page.getByPlaceholder("Ask about leave, working hours, benefits…");
    await expect(box).toBeEnabled();
    await tabTo(page, box, 80);
    await expectVisibleFocus(box, page.locator("form").filter({ has: box }));
    await page.keyboard.type("Is there a bicycle shed at the office?");
    await page.keyboard.press("Enter");
    const reply = page.getByRole("article", { name: "The assistant couldn’t answer" }).last();
    await expect(reply).toBeVisible({ timeout: 60_000 });

    await tabTo(page, reply.getByRole("link", { name: "Create HR request" }), 60);
    await page.keyboard.press("Enter");
    const title = page.getByLabel("Title");
    await expect(title).not.toHaveValue("");

    const category = page.getByLabel("Category");
    await tabTo(page, category, 5);
    await page.keyboard.press("ArrowDown");
    await expect(category).not.toHaveValue("");
    await tabTo(page, page.getByRole("button", { name: "Send to HR" }), 5);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/requests\/[0-9a-f-]{36}$/);
  });
});

test.describe("reduced motion", () => {
  /**
   * Records elements that MOVE, seen two ways: an inline transform that takes three or more values within half
   * a second (animated frame by frame), or a running browser animation of the position/size. An element set
   * once (the sidebar marker jumping to the current page, a card placed where it belongs) is not movement.
   */
  async function recordMovement(page: Page) {
    await page.addInitScript(() => {
      const w = window as unknown as { __moves: string[] };
      w.__moves = [];
      const seen = new WeakMap<Element, { t: number; v: string }[]>();
      new MutationObserver((records) => {
        const now = performance.now();
        for (const r of records) {
          const el = r.target as HTMLElement;
          const v = el.style?.transform;
          if (v === undefined) continue;
          const list = (seen.get(el) ?? []).filter((x) => now - x.t < 500);
          if (list.at(-1)?.v !== v) list.push({ t: now, v });
          seen.set(el, list);
          if (new Set(list.map((x) => x.v)).size >= 3) {
            w.__moves.push(`${el.tagName.toLowerCase()}.${el.className.toString().slice(0, 40)}: ${v}`);
            seen.set(el, []);
          }
        }
      }).observe(document, { subtree: true, attributes: true, attributeFilter: ["style"] });

      // Animations the browser runs itself (Motion's hardware-accelerated ones, CSS transitions): any running
      // animation longer than 50 ms whose keyframes change the position or size.
      const moving = (k: Keyframe) => [k.transform, k.translate, k.scale, k.rotate].find((x) => x != null);
      setInterval(() => {
        for (const a of document.getAnimations()) {
          if (a.playState !== "running" || !(a.effect instanceof KeyframeEffect)) continue;
          if (Number(a.effect.getTiming().duration) < 50) continue;
          const values = new Set(
            a.effect
              .getKeyframes()
              .map(moving)
              .filter((x) => x != null),
          );
          if (values.size >= 2) {
            const el = a.effect.target as Element | null;
            w.__moves.push(`${el?.tagName.toLowerCase() ?? "?"} animation: ${[...values].join(" → ")}`);
          }
        }
      }, 40);
    });
  }

  async function browse(page: Page): Promise<string[]> {
    for (const name of ["HR requests", "Usage", "HR assistant"]) {
      await page.getByRole("link", { name, exact: true }).first().click();
      await page.waitForTimeout(1_200); // longer than the slowest entrance animation
    }
    return page.evaluate(() => (window as unknown as { __moves: string[] }).__moves);
  }

  test("pages don't slide or scale in when the system asks for reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await recordMovement(page);
    await signIn(page, PEOPLE.admin, "/");
    expect(await browse(page)).toEqual([]);
  });

  test("control: the same browsing does move without that setting (so the check above can see movement)", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await recordMovement(page);
    await signIn(page, PEOPLE.admin, "/");
    expect((await browse(page)).length).toBeGreaterThan(0);
  });
});
