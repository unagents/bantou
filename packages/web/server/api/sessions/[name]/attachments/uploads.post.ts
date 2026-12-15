import { getCenterClient } from "../../../../utils/center/client";
import { createUploadBeginHandler } from "../../../../utils/terminal/handlers";
import { uploadStore } from "../../../../utils/terminal/upload-store";

export default createUploadBeginHandler(() => getCenterClient(), uploadStore);
