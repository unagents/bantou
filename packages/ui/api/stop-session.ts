import { M_STOP_SESSION } from "./graphql-docs";
import { isSchemaRejection } from "./session-changes-util";

/** Shown when the center has no `stopSession` yet (an older center rejects the document). */
export const STOP_NEEDS_UPDATE = "center を更新すると使えます";

/** `stopSession` through `request`; a schema rejection (an older center) becomes `STOP_NEEDS_UPDATE`. */
export async function stopSessionWith(request: (doc: string, vars: Record<string, unknown>) => Promise<unknown>, name: string): Promise<void> {
  try {
    await request(M_STOP_SESSION, { name });
  } catch (e) {
    if (isSchemaRejection(e)) throw new Error(STOP_NEEDS_UPDATE);
    throw e;
  }
}
