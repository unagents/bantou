import { getCenterClient } from "../../../../utils/center/client";
import { createAttachmentReadHandler } from "../../../../utils/terminal/handlers";

export default createAttachmentReadHandler(() => getCenterClient());
