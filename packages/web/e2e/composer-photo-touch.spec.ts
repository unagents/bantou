import { photoTouchTests } from "./composer-photo-touch.shared";

for (const vp of [{ width: 390, height: 844 }, { width: 390, height: 400 }, { width: 320, height: 568 }]) photoTouchTests(vp, true);
