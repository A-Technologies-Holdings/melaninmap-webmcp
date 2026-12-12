import { test, expect } from "./fixtures.mjs";
import { startDemo } from "../examples/localGateway.mjs";

test("the loopback demo exchanges a proof only after confirmation", async ({ page }) => {
  const demo = await startDemo();
  try {
    const calls = [];
    page.on("request", request => {
      if (request.method() === "POST") calls.push(new URL(request.url()).pathname);
    });
    await page.goto(demo.url);
    const request = page.getByRole("button", { name: "Request two tickets" });
    await request.click();
    await page.getByRole("button", { name: "Not now" }).click();
    await expect(page.getByRole("status")).toContainText("declined");
    expect(calls).toEqual([]);
    await request.click();
    await page.getByRole("button", { name: "Simulate hold" }).click();
    await expect(page.getByRole("status")).toHaveText("Simulated hold #1");
    expect(calls).toEqual(["/consent", "/hold"]);
  } finally { await demo.close(); }
});
