import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequestDetailLoader, type RequestDetailState } from "../composables/requestDetailLoader";
import { RequestDetailError } from "../api/session-changes-util";
import type { SessionRequestDetail } from "../types";

const detail = (title: string): SessionRequestDetail => ({
  id: "r1", title, lane: "todo", project: "", kind: "", protocol: "", tags: [], change: null, updatedAt: 1, body: "b",
  steps: [], history: [], artifacts: [], missingSources: [], deletable: true,
});

function harness() {
  const states: RequestDetailState[] = [];
  const pending: { session: string; id: string; resolve: (d: SessionRequestDetail) => void; reject: (e: unknown) => void }[] = [];
  const loader = createRequestDetailLoader({
    fetch: (session, id) => new Promise((resolve, reject) => pending.push({ session, id, resolve, reject })),
    setState: (s) => states.push(s),
  });
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return { loader, states, pending, last: () => states.at(-1)!, flush };
}

test("reads the detail at once when a request is selected, and shows it", async () => {
  const h = harness();
  h.loader.select("s", "r1");
  assert.equal(h.pending.length, 1);
  assert.deepEqual([h.pending[0]!.session, h.pending[0]!.id], ["s", "r1"]);
  assert.deepEqual(h.last(), { detail: null, error: null, loading: true });
  h.pending[0]!.resolve(detail("A"));
  await h.flush();
  assert.deepEqual(h.last(), { detail: detail("A"), error: null, loading: false });
});

test("never reads by itself: nothing but select and reload asks", async () => {
  const h = harness();
  h.loader.select("s", "r1");
  h.pending[0]!.resolve(detail("A"));
  await h.flush();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(h.pending.length, 1);
});

test("reload keeps the shown detail while it reads, and replaces it with the new one", async () => {
  const h = harness();
  h.loader.select("s", "r1");
  h.pending[0]!.resolve(detail("A"));
  await h.flush();
  void h.loader.reload();
  assert.deepEqual(h.last(), { detail: detail("A"), error: null, loading: true });
  h.pending[1]!.resolve(detail("B"));
  await h.flush();
  assert.equal(h.last().detail!.title, "B");
});

test("the answer of an older read is not shown after a newer read", async () => {
  const h = harness();
  h.loader.select("s", "r1");
  void h.loader.reload();
  h.pending[1]!.resolve(detail("new"));
  await h.flush();
  h.pending[0]!.resolve(detail("old"));
  await h.flush();
  assert.equal(h.last().detail!.title, "new");
  assert.ok(h.states.every((s) => s.detail?.title !== "old"));
});

test("an answer of the request that was open before is dropped when another is selected", async () => {
  const h = harness();
  h.loader.select("s", "r1");
  h.loader.select("s", "r2");
  h.pending[0]!.resolve(detail("r1's"));
  await h.flush();
  assert.equal(h.last().detail, null);
  h.pending[1]!.resolve(detail("r2's"));
  await h.flush();
  assert.equal(h.last().detail!.title, "r2's");
});

test("a failure shows its reason, never an empty detail; a failed reload keeps the last detail beside the reason", async () => {
  const h = harness();
  h.loader.select("s", "r1");
  const gone = new RequestDetailError({ message: "m", detail: "d", code: "NOT_FOUND" });
  h.pending[0]!.reject(gone);
  await h.flush();
  assert.deepEqual(h.last(), { detail: null, error: gone, loading: false });
  void h.loader.reload();
  h.pending[1]!.resolve(detail("A"));
  await h.flush();
  assert.deepEqual(h.last(), { detail: detail("A"), error: null, loading: false });
  void h.loader.reload();
  h.pending[2]!.reject(gone);
  await h.flush();
  assert.deepEqual(h.last(), { detail: detail("A"), error: gone, loading: false });
});

test("selecting none clears, and an answer after dispose is dropped", async () => {
  const h = harness();
  h.loader.select("s", "r1");
  h.loader.select(undefined, undefined);
  assert.deepEqual(h.last(), { detail: null, error: null, loading: false });
  h.pending[0]!.resolve(detail("late"));
  await h.flush();
  assert.equal(h.last().detail, null);
  h.loader.select("s", "r1");
  h.loader.dispose();
  h.pending[1]!.resolve(detail("after dispose"));
  await h.flush();
  assert.equal(h.last().detail, null);
});
