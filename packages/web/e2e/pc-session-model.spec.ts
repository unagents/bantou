import { test, expect } from "./fixtures";

// W33: at PC width the session's header shows its model too (the default as "既定"). 0.1.112: no agent name in it (the icon's colour says it).
test("pc: the header shows the model, not the agent's name", async ({ page, stack }) => {
  stack.center.tools.set("session_list", [{ name: "alpha", state: "connected" }, { name: "beta", state: "connected", model: "claude-opus-4" }]);
  await page.goto("/s/alpha");
  const mark = page.getByTestId("session-bar").getByTestId("session-model-mark");
  await expect(mark.getByTestId("session-model-agent")).toHaveCount(0);
  await expect(mark).not.toContainText("Claude");
  await expect(mark.getByTestId("session-model-name")).toHaveText("既定");
  await page.goto("/s/beta");
  await expect(mark.getByTestId("session-model-name")).toHaveText("claude-opus-4");
});
