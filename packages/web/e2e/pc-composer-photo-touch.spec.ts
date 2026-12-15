import { photoTouchTests } from "./composer-photo-touch.shared";

photoTouchTests({ width: 1180, height: 820 }, true);
photoTouchTests({ width: 1440, height: 900 }, false);
