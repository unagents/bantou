// 一時チャットの状態（実名ごと）と、開く・閉じる・URL（?temp=1）。PC の枠と phone の page が共有する。
// 閉じる（closeTempChat）は「戻る」・一覧へ・別 session へ移る時だけ。読み直し・通信切れでは呼ばない（center の 10 分の保険に任せる）。
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import { graphql } from "../api/graphql";
import { Q_CENTER_FEATURES } from "../api/center-features";
import { useConversationStore } from "./useConversationStore";
import { canOpenTemp, isTempKey, M_CLOSE_TEMP, M_OPEN_TEMP, openFailureText, Q_TEMP_CHAT, realNameOf, tempKeyOf } from "./tempChat";

type Phase = "starting" | "active";
const phases = reactive<Record<string, Phase>>({});
const features = ref<string[] | null>(null);
/** 外で閉じられた一時チャット（実名ごと）。center に問い合わせて null だった時だけ立つ（通信が切れただけでは立てない）。 */
const closedNames = reactive<Record<string, boolean>>({});
const checking = new Set<string>();
/** 一時チャットが center に在るか見る。無い（null）と答えた時だけ「閉じられた」にする。失敗（通信切れ）は何もしない。 */
export async function checkTempClosed(key: string): Promise<void> {
  const n = realNameOf(key);
  if (!isTempKey(key) || phases[n] !== "active" || closedNames[n] || checking.has(n)) return;
  checking.add(n);
  try {
    const r = await graphql.request<{ tempChat?: { key: string } | null }>(Q_TEMP_CHAT, { session: n });
    if (r.tempChat === null && phases[n] === "active") closedNames[n] = true;
  } catch {
    // 通信が切れただけかもしれない: 閉じたとは言わない
  } finally {
    checking.delete(n);
  }
}
let asked: Promise<void> | null = null;
function askFeatures() {
  asked ??= graphql
    .request<{ centerVersion?: { protocolFeatures?: string[] } | null }>(Q_CENTER_FEATURES)
    .then((r) => void (features.value = r.centerVersion?.protocolFeatures ?? []))
    .catch(() => void (asked = null));
  return asked;
}

export function useTempChat(name: () => string, agent: () => string | undefined) {
  const route = useRoute();
  const router = useRouter();
  void askFeatures();
  const phase = computed<Phase | null>(() => phases[name()] ?? null);
  const key = computed(() => tempKeyOf(name()));
  const isTemp = computed(() => phase.value !== null);
  const error = ref<string | null>(null);
  const closed = computed(() => !!closedNames[name()]);
  const { store } = useConversationStore();
  // 会話が空になった（resync・つなぎ直し）時に、center に在るか見る
  const off = store.onChange((s) => {
    if (s !== key.value || phase.value !== "active" || closed.value) return;
    const st = store.get(s);
    if (!st || st.events.length === 0) void checkTempClosed(s);
  });
  onBeforeUnmount(off);
  const canOpen = computed(() => canOpenTemp(features.value, agent()));
  let pushed = false;

  async function openFor(n: string) {
    error.value = null;
    delete closedNames[n];
    phases[n] = "starting";
    try {
      await graphql.request(M_OPEN_TEMP, { session: n });
      if (phases[n] === "starting") phases[n] = "active";
    } catch (e) {
      delete phases[n];
      error.value = openFailureText(e);
      if (route.query.temp && name() === n) void router.replace({ query: { ...route.query, temp: undefined } });
    }
  }
  async function closeFor(n: string) {
    delete closedNames[n];
    if (!phases[n]) return;
    delete phases[n];
    try {
      await graphql.request(M_CLOSE_TEMP, { session: n });
    } catch {
      // 閉じ損ねは center の 10 分の保険に任せる
    }
  }
  /** 「開き直す」: 新しい一時チャットを開く（書きかけの文は鍵が同じなので残る）。 */
  function reopen() {
    const n = name();
    if (n) void openFor(n);
  }
  /** 吹き出しの釦: URL に ?temp=1 を pushState（端末の「戻る」で閉じる）。開くのは下の watch。 */
  function open() {
    pushed = true;
    void router.push({ query: { ...route.query, temp: "1" } });
  }
  /** 「戻る」の釦 */
  function back() {
    if (pushed) {
      pushed = false;
      router.back();
    } else void router.replace({ query: { ...route.query, temp: undefined } });
  }
  // URL が正本: ?temp=1 が在れば開く（読み直しは続きから）、無ければ閉じる（端末の「戻る」）。
  let seen: string | null = null;
  watch(
    () => [name(), route.query.temp === "1"] as const,
    ([n, want]) => {
      const moved = !!seen && seen !== n; // 別の session へ移った時は、残った ?temp=1 で開き直さない（PC の枠は最初 "" で、選ばれてから実名になる: それは移動でない）
      seen = n;
      if (moved) {
        if (want) void router.replace({ query: { ...route.query, temp: undefined } });
      } else if (want && n && !phases[n]) void openFor(n);
      else if (!want && phases[n]) void closeFor(n);
    },
    { immediate: true },
  );
  // 別の session へ移る時は前の session の一時チャットを閉じる
  watch(name, (_now, before) => {
    if (before) void closeFor(before);
    pushed = false;
    error.value = null;
  });
  onBeforeUnmount(() => void closeFor(name()));
  return { key, isTemp, phase, error, canOpen, closed, reopen, open, back };
}
