/** center の permissionMode のうち、道具の許可を問わずに許す物（plugin の対話と center の supervisor が同じ物を読む。SDK は許可を常に問うので、これらは答える側で許す）。 */
export const JAI_AUTO_ALLOW_MODES: ReadonlySet<string> = new Set(["auto", "bypassPermissions"]);
