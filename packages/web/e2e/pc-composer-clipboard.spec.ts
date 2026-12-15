import { test } from "./fixtures";
import { CONV } from "./conversation-session.shared";
import { clipboardTests } from "./composer-clipboard.shared";

test.use({ viewport: { width: 1440, height: 900 } });
test.describe("PC width: composer clipboard", () => clipboardTests(`/s/${CONV}`, "pane-row"));
