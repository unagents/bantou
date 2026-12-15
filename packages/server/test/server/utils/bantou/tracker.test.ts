import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createTracker, TRACKER_INTERVAL_MS, type TrackerSocket } from "../../../../server/utils/bantou/tracker";

class FakeSocket implements TrackerSocket {
  readyState = 0;
  sent: string[] = [];
  /** 開いた時にすぐ書く 1 行（E5）。sent（出力・待ちで書く行）とは分ける */
  hello: string[] = [];
  private helloDone = false;
  closed = false;
  private l: Record<string, Array<() => void>> = {};
  send(d: string): void {
    if (!this.helloDone) {
      this.helloDone = true;
      this.hello.push(d);
      return;
    }
    this.sent.push(d);
  }
  close(_code?: number, _reason?: string): void {
    this.closed = true;
    this.readyState = 3;
  }
  addEventListener(t: "open" | "error" | "close", fn: () => void): void {
    (this.l[t] ??= []).push(fn);
  }
  emit(t: "open" | "error" | "close"): void {
    if (t === "open") {
      this.readyState = 1;
      this.helloDone = false;
    }
    for (const fn of this.l[t] ?? []) fn();
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

test("tracker: 間隔は 5 秒", () => {
  assert.equal(TRACKER_INTERVAL_MS, 5000);
});

test("tracker: 間隔の間に出力が在った時だけ { parent-id, at } を 1 行書く。無音の間は書かない", async () => {
  const sock = new FakeSocket();
  sock.readyState = 1;
  const t = createTracker({ parentId: "cap-1", ws: "ws://x", intervalMs: 30, connect: () => sock, now: () => new Date("2026-11-23T01:02:03.000Z") });
  await sleep(80);
  assert.deepEqual(sock.sent, [], "無音の間は書かない");
  t.touch();
  t.touch();
  t.touch();
  await sleep(50);
  assert.equal(sock.sent.length, 1, "間隔の間の出力は何回でも 1 行");
  assert.deepEqual(JSON.parse(sock.sent[0] as string), { "parent-id": "cap-1", at: "2026-11-23T01:02:03.000Z" });
  assert.deepEqual(Object.keys(JSON.parse(sock.sent[0] as string)).sort(), ["at", "parent-id"]);
  await sleep(80);
  assert.equal(sock.sent.length, 1, "出力が止まれば書かない");
  t.touch();
  await sleep(50);
  assert.equal(sock.sent.length, 2);
  t.close();
  assert.equal(sock.closed, true);
});

test("tracker: ws の error / close の後は書かない。close 後の touch も書かない", async () => {
  const a = new FakeSocket();
  a.readyState = 1;
  const logs: string[] = [];
  const t = createTracker({ parentId: "c", ws: "ws://x", intervalMs: 20, connect: () => a, log: (m) => logs.push(m) });
  a.emit("error");
  t.touch();
  await sleep(50);
  assert.deepEqual(a.sent, []);
  assert.ok(logs.some((l) => l.includes("接続エラー")));
  t.close();

  const b = new FakeSocket();
  b.readyState = 1;
  const t2 = createTracker({ parentId: "c", ws: "ws://x", intervalMs: 20, connect: () => b });
  t2.close();
  t2.touch();
  await sleep(50);
  assert.deepEqual(b.sent, []);
});

test("tracker: ws が切れたら繋ぎ直す（間隔は reconnectMs、既定 5 秒）。切れている間の書き込みは捨てる。tracker を閉じたら繋ぎ直さない", async () => {
  const socks: FakeSocket[] = [];
  const connect = (): FakeSocket => {
    const s = new FakeSocket();
    socks.push(s);
    return s;
  };
  const t = createTracker({ parentId: "c", ws: "ws://x", intervalMs: 20, reconnectMs: 40, connect });
  socks[0]!.emit("open");
  t.touch();
  await sleep(30);
  assert.equal(socks[0]!.sent.length, 1);
  // 切れる → 切れている間（繋ぎ直す前）の出力は書かない・溜めない
  socks[0]!.emit("close");
  t.touch();
  await sleep(25);
  assert.equal(socks.length, 1, "間隔を置くまで繋ぎ直さない");
  assert.equal(socks[0]!.sent.length, 1);
  await sleep(60);
  assert.equal(socks.length, 2, "繋ぎ直す");
  socks[1]!.emit("open");
  assert.deepEqual(socks[1]!.sent, [], "切れていた間の分は溜めていない");
  t.touch();
  await sleep(40);
  assert.equal(socks[1]!.sent.length, 1, "繋ぎ直した後は書く");
  // error でも繋ぎ直す。繋ぎ直しは繋がるまで続く
  socks[1]!.emit("error");
  await sleep(70);
  assert.equal(socks.length, 3);
  socks[2]!.emit("close");
  await sleep(70);
  assert.equal(socks.length, 4);
  t.close();
  socks[3]!.emit("close");
  await sleep(100);
  assert.equal(socks.length, 4, "閉じた後は繋ぎ直さない");
});

test("tracker: 開けない（connect が投げる）間も繋がるまで繋ぎ直す", async () => {
  const sock = new FakeSocket();
  let n = 0;
  const t = createTracker({
    parentId: "c",
    ws: "ws://x",
    intervalMs: 20,
    reconnectMs: 30,
    connect: () => {
      if (++n < 3) throw new Error("refused");
      return sock;
    },
  });
  await sleep(120);
  assert.equal(n, 3);
  sock.emit("open");
  t.touch();
  await sleep(40);
  assert.equal(sock.sent.length, 1);
  t.close();
});

test("tracker: ws を開けない（connect が投げる）時もログだけで落ちない", async () => {
  const logs: string[] = [];
  const t = createTracker({
    parentId: "c",
    ws: "bad",
    intervalMs: 20,
    connect: () => {
      throw new Error("bad url");
    },
    log: (m) => logs.push(m),
  });
  t.touch();
  await sleep(40);
  t.close();
  assert.ok(logs.some((l) => l.includes("bad url")));
});

test("tracker: log に ws の token（?token=...）を出さない（接続エラー・開けない・書けない）", async () => {
  const url = "ws://center.example:9/ws?token=SECRET123";
  // 接続エラー
  const logs1: string[] = [];
  const s = new FakeSocket();
  const t1 = createTracker({ parentId: "c", ws: url, intervalMs: 20, connect: () => s, log: (m) => logs1.push(m) });
  s.emit("error");
  t1.close();
  // 接続エラーの 1 行と、「候補の全部に繋げない」の 1 行（どちらも伏せた URL）
  assert.ok(logs1.length === 2 && logs1.every((l) => l.includes("ws://center.example:9/ws?***")) && logs1[0]!.includes("接続エラー") && logs1[1]!.includes("全部に繋げない"), logs1.join("|"));
  // connect が URL 入りの文言で投げる
  const logs2: string[] = [];
  const t2 = createTracker({
    parentId: "c",
    ws: url,
    connect: () => {
      throw new Error(`Invalid URL: ${url}`);
    },
    log: (m) => logs2.push(m),
  });
  t2.close();
  assert.ok(logs2.length === 2 && logs2[0]!.includes("Invalid URL: ws://center.example:9/ws?***") && logs2[1]!.includes("全部に繋げない"), logs2.join("|"));
  // send が URL 入りの文言で投げる
  const logs3: string[] = [];
  const s3 = new FakeSocket();
  s3.send = () => {
    throw new Error(`write failed to ${url}`);
  };
  const t3 = createTracker({ parentId: "c", ws: url, intervalMs: 20, connect: () => s3, log: (m) => logs3.push(m) });
  s3.emit("open");
  t3.touch();
  await sleep(50);
  t3.close();
  assert.ok(logs3.length === 2 && logs3[0]!.includes("ws が開いた") && logs3[1]!.includes("書けない"), logs3.join("|"));
  for (const l of [...logs1, ...logs2, ...logs3]) assert.ok(!l.includes("SECRET123"), l);
});

test("tracker: 実 WebSocket（global）で ws の受け側に 1 行届く", async () => {
  const received: string[] = [];
  // 受け側は最小の WebSocket サーバ（ws パッケージ無し）: handshake して text frame を読む
  const { createHash } = await import("node:crypto");
  const server = createServer();
  const sockets = new Set<import("node:stream").Duplex>();
  server.on("upgrade", (req, socket) => {
    sockets.add(socket as import("node:net").Socket);
    const key = req.headers["sec-websocket-key"] as string;
    const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on("data", (buf: Buffer) => {
      // client → server は mask 付き。1 frame・短い payload だけ読む
      const len = (buf[1] as number) & 0x7f;
      const mask = buf.subarray(2, 6);
      const payload = Buffer.from(buf.subarray(6, 6 + len));
      for (let i = 0; i < payload.length; i++) payload[i] = (payload[i] as number) ^ (mask[i % 4] as number);
      if (((buf[0] as number) & 0x0f) === 1) received.push(payload.toString("utf8"));
    });
    socket.on("error", () => {});
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const t = createTracker({ parentId: "cap-9", ws: `ws://127.0.0.1:${port}/x`, intervalMs: 30 });
  try {
    await sleep(100); // 接続を待つ
    t.touch();
    assert.ok(received.length >= 1, "開いた時の 1 行が届く（この受け側は 1 data に 1 frame だけ読む）");
    assert.equal(received.length, 1);
    const body = JSON.parse(received[0] as string) as Record<string, string>;
    assert.equal(body["parent-id"], "cap-9");
    assert.ok(!Number.isNaN(Date.parse(body.at as string)));
  } finally {
    t.close();
    for (const s of sockets) s.destroy();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

// -- protocol 2.1.0: 候補の全部へ同時に繋ぎ、最初に開いた 1 本を使う ---------------------------

/** URL ごとに FakeSocket を作って覚える connect。 */
function fakeNet() {
  const opened: Array<{ url: string; sock: FakeSocket }> = [];
  const connect = (url: string): FakeSocket => {
    const sock = new FakeSocket();
    opened.push({ url, sock });
    return sock;
  };
  const of = (url: string): FakeSocket[] => opened.filter((o) => o.url === url).map((o) => o.sock);
  return { opened, connect, of };
}

test("tracker 候補: 全部へ同時に開き、最初に開いた 1 本だけを使う。残りは閉じる。後から開いた物も使わない", async () => {
  const net = fakeNet();
  const logs: string[] = [];
  let opens = 0;
  const t = createTracker({ parentId: "c", ws: "ws://legacy/ws", urls: () => ["ws://a/ws?token=T", "ws://b/ws?token=T", "ws://c/ws?token=T"], intervalMs: 20, reconnectMs: 1000, connect: net.connect, onOpen: () => void opens++, log: (m) => logs.push(m) });
  assert.deepEqual(net.opened.map((o) => o.url), ["ws://a/ws?token=T", "ws://b/ws?token=T", "ws://c/ws?token=T"], "待たずに全部を開く。ws 1 個（旧い形）は候補が在る時は使わない");
  const [a, b, c] = net.opened.map((o) => o.sock);
  b!.emit("open");
  assert.equal(opens, 1);
  assert.ok(a!.closed && c!.closed && !b!.closed, "残りは閉じる");
  // 閉じた試行の close / 遅れた open が届いても、使う 1 本は変わらない
  a!.emit("close");
  c!.emit("open");
  t.touch();
  await sleep(40);
  assert.equal(b!.sent.length, 1);
  assert.deepEqual([a!.sent.length, c!.sent.length], [0, 0]);
  assert.equal(opens, 1);
  assert.ok(logs.some((l) => l.includes("ws が開いた: ws://b/ws?***")));
  assert.ok(logs.every((l) => !l.includes("token=T")), logs.join("|"));
  t.close();
  assert.ok(b!.closed);
});

test("tracker 候補: 先頭に届かなくても、届く候補で繋がる（H1: server ごとに届く network が違う）", async () => {
  const net = fakeNet();
  const t = createTracker({ parentId: "c", ws: "ws://x", urls: () => ["ws://tailscale/ws", "ws://lan/ws"], intervalMs: 20, reconnectMs: 1000, connect: net.connect });
  net.of("ws://tailscale/ws")[0]!.emit("error");
  net.of("ws://lan/ws")[0]!.emit("open");
  t.touch();
  await sleep(40);
  assert.equal(net.of("ws://lan/ws")[0]!.sent.length, 1);
  t.close();
});

test("tracker 候補: 繋ぐたびに最新の候補を引く（覚えが置き換わると、次の繋ぎ直しから新しい候補）。全部に繋げない時は 1 回だけ知らせ、繋がったら次の時にまた知らせる", async () => {
  const net = fakeNet();
  let urls = ["ws://old-1/ws", "ws://old-2/ws"];
  let unreachable = 0;
  const logs: string[] = [];
  const t = createTracker({ parentId: "c", ws: "ws://x", urls: () => urls, intervalMs: 20, reconnectMs: 30, connect: net.connect, onUnreachable: () => void unreachable++, log: (m) => logs.push(m) });
  net.of("ws://old-1/ws")[0]!.emit("error");
  assert.equal(unreachable, 0, "まだ返っていない候補が在る間は「全部」ではない");
  net.of("ws://old-2/ws")[0]!.emit("close");
  assert.equal(unreachable, 1);
  assert.ok(logs.some((l) => l.includes("候補の全部に繋げない: ws://old-1/ws, ws://old-2/ws")));
  // 同じ候補で試し直す（間隔は既存の繋ぎ直しの間隔）。失敗が続いても知らせは 1 回
  await sleep(50);
  assert.equal(net.of("ws://old-1/ws").length, 2);
  net.of("ws://old-1/ws")[1]!.emit("error");
  net.of("ws://old-2/ws")[1]!.emit("error");
  assert.equal(unreachable, 1);
  // center-info で覚えが置き換わった
  urls = ["ws://new/ws"];
  await sleep(50);
  const fresh = net.of("ws://new/ws");
  assert.equal(fresh.length, 1, "次の繋ぎ直しで新しい候補を使う");
  fresh[0]!.emit("open");
  t.touch();
  await sleep(40);
  assert.equal(fresh[0]!.sent.length, 1);
  // 切れて、また全部に繋げない → もう 1 回知らせる
  fresh[0]!.emit("close");
  await sleep(50);
  net.of("ws://new/ws")[1]!.emit("error");
  assert.equal(unreachable, 2);
  t.close();
});

test("tracker 候補: 返ってこない試行（OS の待ち）は重ねて開かない。その間も他の候補は試し直す", async () => {
  const net = fakeNet();
  const t = createTracker({ parentId: "c", ws: "ws://x", urls: () => ["ws://hang/ws", "ws://refused/ws"], intervalMs: 20, reconnectMs: 30, connect: net.connect });
  net.of("ws://refused/ws")[0]!.emit("error");
  await sleep(100);
  assert.equal(net.of("ws://hang/ws").length, 1, "返っていない候補は重ねない");
  assert.ok(net.of("ws://refused/ws").length >= 2, "返った候補は試し直す");
  // 後から network が上がった
  net.of("ws://refused/ws").at(-1)!.emit("open");
  assert.ok(net.of("ws://hang/ws")[0]!.closed);
  t.close();
});

test("tracker 候補: urls が無い・空（旧い center の launch）は ws 1 個が唯一の候補", async () => {
  const net = fakeNet();
  const t1 = createTracker({ parentId: "c", ws: "ws://legacy/ws", connect: net.connect });
  const t2 = createTracker({ parentId: "c", ws: "ws://legacy2/ws", urls: () => [], connect: net.connect });
  assert.deepEqual(net.opened.map((o) => o.url), ["ws://legacy/ws", "ws://legacy2/ws"]);
  t1.close();
  t2.close();
});

test("tracker 候補: 実 WebSocket で、届かない候補（閉じた port）と届く候補を並べると、届く方に 1 行届く", async () => {
  const lines: string[] = [];
  // 受け側は最小の WebSocket サーバ（上の test と同じ: handshake して text frame を読む）
  const { createHash } = await import("node:crypto");
  const http = createServer();
  const sockets = new Set<import("node:stream").Duplex>();
  http.on("upgrade", (req, socket) => {
    sockets.add(socket);
    const accept = createHash("sha1").update((req.headers["sec-websocket-key"] as string) + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on("data", (buf: Buffer) => {
      const len = (buf[1] as number) & 0x7f;
      const mask = buf.subarray(2, 6);
      const payload = Buffer.from(buf.subarray(6, 6 + len));
      for (let i = 0; i < payload.length; i++) payload[i] = (payload[i] as number) ^ (mask[i % 4] as number);
      if (((buf[0] as number) & 0x0f) === 1) lines.push(payload.toString("utf8"));
    });
    socket.on("error", () => {});
  });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  const port = (http.address() as AddressInfo).port;
  // 閉じた port を 1 個作る
  const dead = createServer();
  await new Promise<void>((r) => dead.listen(0, "127.0.0.1", r));
  const deadPort = (dead.address() as AddressInfo).port;
  await new Promise<void>((r) => dead.close(() => r()));
  let opened = 0;
  const t = createTracker({ parentId: "cap-9", ws: "ws://127.0.0.1:1/none", urls: () => [`ws://127.0.0.1:${deadPort}/ws/worker?token=t`, `ws://127.0.0.1:${port}/ws/worker?token=t`], intervalMs: 30, onOpen: () => void opened++ });
  try {
    const end = Date.now() + 5000;
    while (opened === 0 && Date.now() < end) await sleep(20);
    assert.equal(opened, 1);
    t.touch();
    while (lines.length === 0 && Date.now() < end) await sleep(20);
    assert.equal(JSON.parse(lines[0]!)["parent-id"], "cap-9");
  } finally {
    t.close();
    for (const c of sockets) c.destroy();
    await new Promise<void>((r) => http.close(() => r()));
  }
});

test("tracker 候補: 返らない候補とすぐ失敗する候補が混ざった時、「全部に繋げない」は次の巡で開いた試行が全部終わった時点で立つ（返らない候補の OS の待ちを待たない）", async () => {
  const net = fakeNet();
  let unreachable = 0;
  const logs: string[] = [];
  const t = createTracker({ parentId: "c", ws: "ws://x", urls: () => ["ws://hang/ws", "ws://refused/ws"], intervalMs: 20, reconnectMs: 30, connect: net.connect, onUnreachable: () => void unreachable++, log: (m) => logs.push(m) });
  // 1 巡目: 2 本を開く。片方は返らない。もう片方が失敗しても、同じ巡の試行が残っているので「全部」ではない
  net.of("ws://refused/ws")[0]!.emit("error");
  assert.equal(unreachable, 0);
  // 2 巡目（繋ぎ直しの間隔の後）: 返った候補だけを開き直す。それが終われば、この巡で開いた試行は全部終わった
  await sleep(50);
  assert.equal(net.of("ws://refused/ws").length, 2);
  assert.equal(net.of("ws://hang/ws").length, 1);
  assert.equal(unreachable, 0, "2 巡目の試行が終わるまでは立てない");
  net.of("ws://refused/ws")[1]!.emit("error");
  assert.equal(unreachable, 1);
  assert.equal(logs.filter((l) => l.includes("候補の全部に繋げない")).length, 1);
  // 以後の巡で失敗が続いても 1 回だけ
  await sleep(50);
  net.of("ws://refused/ws").at(-1)!.emit("error");
  assert.equal(unreachable, 1);
  // 返らない候補だけの時（どの巡でも新しく開く物が無い）は、その試行が終わるまで立てない
  const net2 = fakeNet();
  let u2 = 0;
  const t2 = createTracker({ parentId: "c", ws: "ws://x", urls: () => ["ws://hang/ws"], intervalMs: 20, reconnectMs: 20, connect: net2.connect, onUnreachable: () => void u2++ });
  await sleep(70);
  assert.equal(u2, 0);
  assert.equal(net2.opened.length, 1);
  net2.opened[0]!.sock.emit("error");
  assert.equal(u2, 1);
  t.close();
  t2.close();
});

test("tracker 候補: 候補が置き換わった時（refresh）、使っている 1 本が新しい候補に無ければ閉じて、待たずに新しい候補で繋ぎ直す。新しい候補に在れば何もしない", async () => {
  const net = fakeNet();
  let urls = ["ws://old/ws?token=T", "ws://keep/ws?token=T"];
  const logs: string[] = [];
  let opens = 0;
  let unreachable = 0;
  const t = createTracker({ parentId: "c", ws: "ws://x", urls: () => urls, intervalMs: 20, reconnectMs: 10_000, connect: net.connect, onOpen: () => void opens++, onUnreachable: () => void unreachable++, log: (m) => logs.push(m) });
  const old = net.of("ws://old/ws?token=T")[0]!;
  old.emit("open");
  // 使っている URL が新しい候補にも在る: そのまま
  urls = ["ws://keep/ws?token=T", "ws://old/ws?token=T", "ws://more/ws?token=T"];
  t.refresh();
  assert.ok(!old.closed);
  assert.equal(net.opened.length, 2, "繋がっている間は新しく開かない");
  // center の address が変わった: 使っている URL が新しい候補に無い
  urls = ["ws://new-1/ws?token=T", "ws://new-2/ws?token=T"];
  t.refresh();
  assert.ok(old.closed, "旧い接続は閉じる（黙って死ぬのを待たない）");
  assert.equal(net.of("ws://new-1/ws?token=T").length, 1, "繋ぎ直しの間隔を待たずに新しい候補を開く");
  assert.equal(net.of("ws://new-2/ws?token=T").length, 1);
  assert.ok(logs.some((l) => l.includes("候補が置き換わったので繋ぎ直す: ws://old/ws?***")));
  // 閉じた旧い接続へは書かない。新しい 1 本へ書く
  t.touch();
  await sleep(40);
  assert.deepEqual(old.sent, []);
  net.of("ws://new-2/ws?token=T")[0]!.emit("open");
  assert.equal(opens, 2);
  t.touch();
  await sleep(40);
  assert.equal(net.of("ws://new-2/ws?token=T")[0]!.sent.length, 1);
  assert.ok(logs.every((l) => !l.includes("token=T")));
  // 繋がっていない時の置き換わり: 旧い候補の試行は捨て、新しい候補をすぐ試す。「全部に繋げない」の知らせもやり直す
  const net2 = fakeNet();
  let urls2 = ["ws://a/ws"];
  let u2 = 0;
  const t2 = createTracker({ parentId: "c", ws: "ws://x", urls: () => urls2, intervalMs: 20, reconnectMs: 10_000, connect: net2.connect, onUnreachable: () => void u2++ });
  net2.of("ws://a/ws")[0]!.emit("error");
  assert.equal(u2, 1);
  urls2 = ["ws://b/ws"];
  t2.refresh();
  assert.equal(net2.of("ws://b/ws").length, 1);
  net2.of("ws://b/ws")[0]!.emit("error");
  assert.equal(u2, 2);
  t.close();
  t2.refresh();
  t2.close();
  assert.equal(unreachable, 0);
});

test("tracker: 待ち中（setWaiting(true)）は出力が無くても間隔ごとに同じ形の { parent-id, at } を書く。false に戻すと出力が在った時だけ", async () => {
  const sock = new FakeSocket();
  sock.readyState = 1;
  const t = createTracker({ parentId: "cap-q", ws: "ws://x", intervalMs: 30, connect: () => sock, now: () => new Date("2026-12-10T00:00:00.000Z") });
  t.setWaiting(true);
  await sleep(100);
  assert.ok(sock.sent.length >= 2, `待ちの間は間隔ごとに書く: ${sock.sent.length}`);
  for (const f of sock.sent) assert.deepEqual(JSON.parse(f), { "parent-id": "cap-q", at: "2026-12-10T00:00:00.000Z" });
  t.setWaiting(false);
  await sleep(40);
  const n = sock.sent.length;
  await sleep(100);
  assert.equal(sock.sent.length, n, "待ちが終われば無音の間は書かない");
  t.close();
});

test("tracker(E5): ws が開くたびにすぐ 1 行書く（無音でも。つなぎ直しの後も）。形は列で待つ時と同じ", async () => {
  const socks: FakeSocket[] = [];
  const t = createTracker({ parentId: "cap-1", ws: "ws://x", intervalMs: 10_000, reconnectMs: 20, connect: () => { const s = new FakeSocket(); socks.push(s); return s; }, now: () => new Date("2026-11-23T01:02:03.000Z") });
  socks[0]!.emit("open");
  assert.equal(socks[0]!.hello.length, 1, "開いた時に書く");
  assert.deepEqual(JSON.parse(socks[0]!.hello[0] as string), { "parent-id": "cap-1", at: "2026-11-23T01:02:03.000Z" });
  socks[0]!.emit("close");
  await sleep(60);
  assert.equal(socks.length, 2);
  socks[1]!.emit("open");
  assert.equal(socks[1]!.hello.length, 1, "つなぎ直しの後にも書く");
  t.close();
});

test("tracker(E5): 終わりの close は code 1000 で閉じる（center が終わった worker と分かる）", () => {
  const sock = new FakeSocket();
  sock.readyState = 1;
  let code: number | undefined;
  sock.close = (c?: number): void => { code = c; sock.readyState = 3; };
  const t = createTracker({ parentId: "cap-1", ws: "ws://x", connect: () => sock });
  t.close();
  assert.equal(code, 1000);
});
