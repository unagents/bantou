// 常駐本体（--serve）を起こす前の支度。Nitro（.output/server/index.mjs）を import する前に bin が呼ぶ。
// node の組み込みだけを使う（npm に出す bin は依存を持たない）。
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { assertNamePrefix, resolveServerName } from "./name.mjs";

/**
 * config を読み、agent-messenger に登録する名前と summary を決める。
 * 名前の prefix は起動 option（optionPrefix、--name-prefix）が config の namePrefix より優先。
 * 機械の ID が読めない・prefix が不正・config が読めない時は投げる（起動しない）。
 */
export function prepareServe(opts) {
  let data;
  try {
    data = JSON.parse(readFileSync(opts.configPath, "utf8"));
  } catch (e) {
    throw new Error(`config を読めない: ${opts.configPath} (${e instanceof Error ? e.message : String(e)})`);
  }
  const obj = data && typeof data === "object" && !Array.isArray(data) ? data : {};
  const configPrefix = obj.namePrefix === undefined ? undefined : assertNamePrefix(obj.namePrefix, `config の namePrefix（${opts.configPath}）`);
  const optionPrefix = opts.optionPrefix === undefined ? undefined : assertNamePrefix(opts.optionPrefix, "--name-prefix");
  const name = resolveServerName({ ...(opts.machineId ? { machineId: opts.machineId } : {}), optionPrefix, configPrefix });
  return { name, summary: `${hostname()} ${opts.workspace}` };
}

/** Nitro の runtimeConfig（@unagents/messenger-nuxt の messenger.name / summary）へ渡す env。 */
export function messengerEnv(prep) {
  return { NUXT_MESSENGER_NAME: prep.name, NUXT_MESSENGER_SUMMARY: prep.summary };
}

/**
 * 内蔵 broker を立ててから Nitro を import する（順を縛る）。
 * @unagents/messenger-nuxt の client は plugin の起動の瞬間に接続を始め、close の hook での登録の解除にも broker が要るので、
 * broker の handle（publish）は Nitro の import より前に置く。startBroker が投げたら Nitro を import しない。
 */
export async function startBrokerThenNitro(steps) {
  const broker = await steps.startBroker();
  steps.publish(broker);
  await steps.importNitro();
}
