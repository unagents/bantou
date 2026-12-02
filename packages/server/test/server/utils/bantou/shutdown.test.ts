import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { stopInOrder } from "../../../../server/utils/bantou/shutdown";
import { startBrokerThenNitro } from "../../../../bin/serve.mjs";

const root = join(import.meta.dirname, "..", "..", "..", "..");

test("stopInOrder: daemon.stop → close の hook（登録の解除）→ broker の停止 の順に行う", async () => {
  const order: string[] = [];
  const step = (name: string) => async (): Promise<void> => {
    await new Promise((r) => setTimeout(r, 5));
    order.push(name);
  };
  await stopInOrder({ stopDaemon: step("daemon.stop"), callClose: step("close"), closeBroker: step("broker.close") });
  assert.deepEqual(order, ["daemon.stop", "close", "broker.close"]);
  // daemon が無い（起動の失敗）時も、解除の後に broker を止める
  order.length = 0;
  await stopInOrder({ callClose: step("close"), closeBroker: step("broker.close") });
  assert.deepEqual(order, ["close", "broker.close"]);
});

test("stopInOrder: close の hook が投げたら broker を止めない（解除が済む前に broker を止めない）", async () => {
  const order: string[] = [];
  await assert.rejects(
    stopInOrder({
      stopDaemon: async () => void order.push("daemon.stop"),
      callClose: async () => {
        throw new Error("close failed");
      },
      closeBroker: async () => void order.push("broker.close"),
    }),
    /close failed/,
  );
  assert.deepEqual(order, ["daemon.stop"]);
});

test("startBrokerThenNitro: broker を立て、handle を置いてから Nitro を import する。broker が立たなければ import しない", async () => {
  const order: string[] = [];
  await startBrokerThenNitro({
    startBroker: async () => {
      await new Promise((r) => setTimeout(r, 5));
      order.push("startBroker");
      return "b";
    },
    publish: (b) => order.push(`publish:${b}`),
    importNitro: async () => void order.push("importNitro"),
  });
  assert.deepEqual(order, ["startBroker", "publish:b", "importNitro"]);
  order.length = 0;
  await assert.rejects(
    startBrokerThenNitro({
      startBroker: async () => {
        throw new Error("no broker");
      },
      publish: () => order.push("publish"),
      importNitro: async () => void order.push("importNitro"),
    }),
    /no broker/,
  );
  assert.deepEqual(order, []);
});

test("bin と plugin は順を縛る helper を通す（bin の Nitro の import は startBrokerThenNitro の importNitro の中だけ、plugin の終了は stopInOrder だけ）", async () => {
  const bin = await readFile(join(root, "bin", "bantou.mjs"), "utf8");
  const nitroImports = bin.match(/import\(join\(binDir, "\.\.", "\.output", "server", "index\.mjs"\)\)/g) ?? [];
  assert.equal(nitroImports.length, 1, "Nitro の import は 1 か所");
  const call = bin.indexOf("await startBrokerThenNitro({");
  assert.notEqual(call, -1);
  const importNitro = bin.indexOf("importNitro:", call);
  assert.ok(importNitro > bin.indexOf("startBroker:", call) && bin.indexOf(nitroImports[0]!) > importNitro, "Nitro の import は importNitro の中");
  assert.equal(bin.indexOf("startOwnBroker("), bin.indexOf("startOwnBroker(", call), "broker は startBroker の中で立てる");

  const plugin = await readFile(join(root, "server", "plugins", "01.bantou.ts"), "utf8");
  assert.equal((plugin.match(/stopInOrder\(/g) ?? []).length, 2, "signal の終了と起動の失敗の 2 か所");
  assert.doesNotMatch(plugin, /daemon\?\.stop\(\)/, "daemon.stop を stopInOrder の外で呼ばない");
  assert.equal((plugin.match(/callHook\("close"\)/g) ?? []).length, 1);
  assert.equal((plugin.match(/broker\.close\(\)/g) ?? []).length, 1);
});
