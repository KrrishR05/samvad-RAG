import { test, expect } from "@playwright/test";

const ROUTES = ["/", "/documents", "/architecture", "/analytics", "/settings", "/faq", "/contact", "/privacy", "/terms"];

test.describe("SAMVAD Mobile & Production Parity Audit", () => {
  for (const route of ROUTES) {
    test(`no horizontal overflow on ${route}`, async ({ page }) => {
      await page.goto(route, { waitUntil: "domcontentloaded" });
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);
    });
  }

  test("mobile navigation drawer opens and closes", async ({ page, isMobile }) => {
    test.skip(!isMobile, "Mobile drawer test");
    await page.goto("/");
    const toggle = page.getByRole("button", { name: /toggle navigation sidebar/i });
    await expect(toggle).toBeVisible();
    await toggle.click();
    await expect(page.getByRole("link", { name: /knowledge base/i })).toBeVisible();
    await page.getByRole("button", { name: /close navigation menu/i }).click();
  });

  test("composer keeps >=16px font on mobile (prevents iOS zoom)", async ({ page, isMobile }) => {
    test.skip(!isMobile, "iOS input zoom guard");
    await page.goto("/");
    const fontSize = await page.locator("textarea").first().evaluate((el) =>
      parseFloat(window.getComputedStyle(el).fontSize)
    );
    expect(fontSize).toBeGreaterThanOrEqual(16);
  });

  test("Hindi/Konkani text renders without errors", async ({ page }) => {
    await page.goto("/");
    const bodyText = await page.textContent("body");
    expect(bodyText).toContain("संवाद");
  });

  test("offline query shows readable error instead of infinite spinner", async ({ page, context }) => {
    await page.goto("/");
    await context.setOffline(true);
    const input = page.locator("textarea").first();
    await input.fill("offline test query");
    await page.getByRole("button", { name: /send query/i }).click();
    await expect(page.getByText(/retry|network|unreachable|offline|failed/i).first()).toBeVisible({
      timeout: 12_000,
    });
    await context.setOffline(false);
  });
});
