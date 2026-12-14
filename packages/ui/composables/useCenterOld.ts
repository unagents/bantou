// UI8: a center without `protocolFeatures` / `conversation-v1` is old. Shared by the main board (PC width) and the web's
// phone pages: `centerOld` turns true once a reachable center is asked and found old (unknown / unreachable stays false).
import { conversationSupport } from "../api/center-features";
import { graphql } from "../api/graphql";

/** The notice text, the same on every screen (data-testid="center-old-notice"). */
export const CENTER_OLD_NOTICE = "center が古い。center を更新すると会話の表示が使える";

/** A session whose view is `terminal` (an older center): the screens no longer draw a terminal. */
export const TERMINAL_VIEW_NOTICE = "この session は古い center の端末の表示。center を更新して";

export function useCenterOld(reachable: () => boolean) {
  const centerOld = ref(false);
  async function check() {
    centerOld.value = (await conversationSupport((d) => graphql.request(d))) === false;
  }
  watch(reachable, (r) => { if (r) void check(); }, { immediate: true });
  return { centerOld };
}
