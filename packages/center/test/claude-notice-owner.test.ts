// 止める前の未読の引き取りは、この center が起こした claude の登録（同じ host 名・その session の作業 dir）だけから読む。
// 同じ broker を使う別の host や、関係ない同じ名前の登録の message は読まない（読んで自分の claude に渡さない）。
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createServerLink, type LinkClient, type LinkPeer } from "../src/server-link.js";
import { createUnreadHandoff } from "../src/unread-handoff.js";
import { testTmp } from "./helpers/test-tmp.js";

const work = mkdtempSync(join(testTmp(), "tmp-cno-"));
test.after(() => rmSync(work, { recursive: true, force: true }));

const HOST = "host-a";
const dirA = join(work, "a");
const dirB = join(work, "b");
mkdirSync(dirA);
mkdirSync(dirB);

function rig(regs: LinkPeer[], owners: Record<string, { hostname: string; cwd: string } | undefined>) {
  const queues = new Map<string, string[]>(regs.map((r) => [r.id, [`to ${r.id}`]]));
  const client: LinkClient = {
    connect: async () => {},
    close: async () => {},
    send: async () => ({}),
    onMessage: () => () => {},
    listPeers: async () => [{ id: "center", name: "bantou-center-test" }, ...regs],
    peer: { id: "center" },
  };
  let n = 0;
  const link = createServerLink({
    name: "bantou-center-test",
    log: () => {},
    clientFactory: () => client,
    brokerPost: async (p, b) => ({ messages: p === "/poll-messages" ? (queues.get((b as { id: string }).id) ?? []).map((text) => ({ id: ++n, from_name: "peer", text })) : [] }),
  });
  const adopted: { to: string; texts: string[] }[] = [];
  const gate = {
    adopt: async (to: string, msgs: { text: string }[]) => void (msgs.length > 0 && adopted.push({ to, texts: msgs.map((m) => m.text).sort() })),
    deliverKept: async () => {},
    unadopt: () => {},
  };
  const handoff = createUnreadHandoff({ link, gate: () => gate as never, peerName: (x) => `${x}-cap`, ownerOf: (x) => owners[x] });
  return { link, handoff, adopted };
}

const own = { hostname: HOST, cwd: dirA };

test("別の host の同じ名前・同じ host の別の作業 dir の同じ名前・情報の欠けた登録は読まない。自分の古い登録 2 つは両方読む", async () => {
  const regs: LinkPeer[] = [
    { id: "other-host", name: "A-cap", hostname: "host-b", cwd: dirA },
    { id: "other-dir", name: "A-cap", hostname: HOST, cwd: dirB },
    { id: "no-host", name: "A-cap", cwd: dirA },
    { id: "no-cwd", name: "A-cap", hostname: HOST },
    { id: "mine-1", name: "A-cap", hostname: HOST, cwd: dirA, pid: 1 },
    { id: "mine-2", name: "A-cap", hostname: HOST, cwd: dirA, pid: 2 },
  ];
  const r = rig(regs, { A: own });
  await r.link.connectKeeping();
  const taken = await r.handoff.takeUnread("A", "A");
  assert.equal(taken.length, 1);
  assert.deepEqual(r.adopted, [{ to: "A", texts: ["to mine-1", "to mine-2"] }]);
  await r.link.close();
});

test("session の host・作業 dir が分からない時は、どの登録も読まない", async () => {
  const r = rig([{ id: "mine", name: "A-cap", hostname: HOST, cwd: dirA }], { A: undefined });
  await r.link.connectKeeping();
  assert.deepEqual(await r.handoff.takeUnread("A", "A"), []);
  await r.handoff.keepOnClose(["A"]);
  assert.deepEqual(r.adopted, []);
  await r.link.close();
});

test("作業 dir が symlink でも、登録の cwd（実 path）と合えば読む", async () => {
  const link = join(work, "link-a");
  symlinkSync(dirA, link);
  const r = rig([{ id: "mine", name: "A-cap", hostname: HOST, cwd: dirA }], { A: { hostname: HOST, cwd: link } });
  await r.link.connectKeeping();
  await r.handoff.takeUnread("A", "A");
  assert.deepEqual(r.adopted, [{ to: "A", texts: ["to mine"] }]);
  await r.link.close();
});

test("改名: 止める前に控えた条件（元の作業 dir）で読む。後で dir が変わっても、別の host の登録は読まない", async () => {
  const regs: LinkPeer[] = [
    { id: "mine", name: "A-cap", hostname: HOST, cwd: dirA },
    { id: "other-host", name: "A-cap", hostname: "host-b", cwd: dirA },
  ];
  const owners: Record<string, { hostname: string; cwd: string } | undefined> = { A: own };
  const r = rig(regs, owners);
  await r.link.connectKeeping();
  const ctx = await r.handoff.prepareTake("A", "B");
  owners.A = undefined; // 改名・移動で A は無くなった
  await r.handoff.takeUnread("A", "B", ctx);
  assert.deepEqual(r.adopted, [{ to: "B", texts: ["to mine"] }]);
  await r.link.close();
});

test("center の終了: 自分の登録だけを読む", async () => {
  const r = rig(
    [
      { id: "mine", name: "A-cap", hostname: HOST, cwd: dirA },
      { id: "other-host", name: "A-cap", hostname: "host-b", cwd: dirA },
      { id: "other-dir", name: "A-cap", hostname: HOST, cwd: dirB },
    ],
    { A: own },
  );
  await r.link.connectKeeping();
  await r.handoff.keepOnClose(["A"]);
  assert.deepEqual(r.adopted, [{ to: "A", texts: ["to mine"] }]);
  await r.link.close();
});
