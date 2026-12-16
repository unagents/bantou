import { test } from "./fixtures";
import { sendToMainTests } from "./send-to-main.shared";

test.use({ viewport: { width: 1440, height: 900 } });
test.describe("send to main (PC 1440)", () => {
  sendToMainTests(test, async (page, name) => {
    if (process.env.F1_SHOTS) await page.screenshot({ path: `${process.env.F1_SHOTS}/1440-${name}.png` });
  });
});
