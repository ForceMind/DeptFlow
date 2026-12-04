import { expect, test, type Route } from "@playwright/test";

for (const joining of [false, true]) {
  test(`${joining ? "移动加入页" : "桌面工作台"}的会话超时和重试`, async ({ page }) => {
    if (joining) await page.setViewportSize({ width: 390, height: 844 });
    const session = { user: { id: "user", email: "fixture@example.test", name: "验收成员" }, organizations: [] };
    let stalled: Route | undefined;
    const methods: string[] = [];
    await page.route("**/api/session", async (route) => {
      methods.push(route.request().method());
      switch (methods.length) {
        case 1: stalled = route; return;
        case 2: await route.fulfill({ status: 503, json: { error: "临时不可用" } }); return;
        default: await route.fulfill({ json: session });
      }
    });
    let linkChecks = 0;
    if (joining) await page.route("**/api/join/link-check", async (route) => {
      linkChecks++;
      await route.fulfill({ json: { organizationLabel: "验收组织" } });
    });
    await page.goto(joining ? "/join#" + "a".repeat(43) : "/");
    await expect(page.getByText("正在检查登录状态…")).toBeVisible();
    const retry = page.getByRole("button", { name: "重新检查" });
    await expect(retry).toBeVisible({ timeout: 18_000 });
    await retry.click();
    await expect(page.getByRole("main").getByRole("alert")).toHaveText("暂时无法检查登录状态");
    await retry.click();
    const restored = joining ? page.getByText("以 验收成员 的账号申请") : page.getByRole("button", { name: "退出" });
    await expect(restored).toBeVisible();
    await stalled?.fulfill({ status: 401, json: { error: "会话已过期" } }).catch(() => {});
    await expect(restored).toBeVisible();
    expect(methods).toEqual(["GET", "GET", "GET"]);
    if (joining) expect(linkChecks).toBe(1);
  });
}
