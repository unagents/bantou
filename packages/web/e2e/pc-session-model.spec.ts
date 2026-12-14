import { test, expect } from "./fixtures";

// W33: at PC width the session's header shows its agent and model too (the default as "既定").
test("pc: the header shows the agent and the model", async ({ page, stack }) => {
  stack.center.tools.set("session_list", [{ name: "alpha", state: "connected" }, { name: "beta", state: "connected", model: "claude-opus-4" }]);
  await page.goto("/s/alpha");
  const mark = page.getByTestId("session-bar").getByTestId("session-model-mark");
  await expect(mark.getByTestId("session-model-agent")).toHaveText("Claude");
  await expect(mark.getByTestId("session-model-name")).toHaveText("既定");
  await page.goto("/s/beta");
  await expect(mark.getByTestId("session-model-name")).toHaveText("claude-opus-4");
});
