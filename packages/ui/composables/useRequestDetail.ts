import { getSessionRequest } from "../api";
import { createRequestDetailLoader, type RequestDetailState } from "./requestDetailLoader";

/**
 * The detail of one request of the selected session: read when it is selected and again when `reload` is called, never by
 * itself. The answer of an older read is dropped (see `createRequestDetailLoader`).
 */
export function useRequestDetail(session: () => string | undefined, id: () => string | undefined) {
  const state = ref<RequestDetailState>({ detail: null, error: null, loading: false });
  const loader = createRequestDetailLoader({
    fetch: getSessionRequest,
    setState: (next) => { state.value = next; },
  });
  watch([session, id], ([s, i]) => loader.select(s, i), { immediate: true });
  onScopeDispose(() => loader.dispose());
  return { state, reload: () => loader.reload() };
}
