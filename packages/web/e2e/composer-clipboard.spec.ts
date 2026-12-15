import { test } from "./fixtures";
import { CONV } from "./conversation-session.shared";
import { clipboardTests } from "./composer-clipboard.shared";

test.use({ viewport: { width: 390, height: 844 } });
test.describe("phone: composer clipboard", () => clipboardTests(`/s/${CONV}`, "phone-session-page"));
