import { getCenterClient } from "../../../../../../../utils/center/client";
import { createUploadPartHandler } from "../../../../../../../utils/terminal/handlers";
import { uploadStore } from "../../../../../../../utils/terminal/upload-store";

export default createUploadPartHandler(() => getCenterClient(), uploadStore);
