import { test } from "./fixtures";
import { sendToMainTests } from "./send-to-main.shared";

test.use({ viewport: { width: 390, height: 844 } });
test.describe("send to main (390)", () => {
  sendToMainTests(test, async (page, name) => {
    if (process.env.F1_SHOTS) await page.screenshot({ path: `${process.env.F1_SHOTS}/390-${name}.png` });
  });
});
