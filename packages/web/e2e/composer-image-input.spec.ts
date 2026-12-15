import { imageFitTests, imageInputTests } from "./composer-image-input.shared";

imageInputTests({ width: 390, height: 844 });
imageInputTests({ width: 320, height: 640 });
imageFitTests();
