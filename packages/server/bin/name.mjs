// agent-messenger に登録する名前の決め方（正本はこの 1 か所）。
// bin（--serve の経路で名前を決めて NUXT_MESSENGER_NAME に入れる）と server の TS 側（server/utils/bantou/name.ts が re-export する）が同じ物を使う。
// node の組み込みだけを使う（npm に出す bin は依存を持たない）。
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

/** key の元に付ける固定の文字列（名前の規約の版）。 */
export const NAME_KEY_SALT = "bantou-name/v1:";

/** key の桁数（sha256 の hex の先頭）。 */
export const NAME_KEY_LENGTH = 10;

/** 名前の prefix（英小文字・数字 1〜16 文字）。 */
export const NAME_PREFIX_PATTERN = /^[a-z0-9]{1,16}$/;

const MACHINE_ID_FILES = ["/etc/machine-id", "/var/lib/dbus/machine-id"];

/** 機械の ID を読む。macOS は IOPlatformUUID、Linux は /etc/machine-id（無ければ /var/lib/dbus/machine-id）。読めなければ投げる。 */
export function readMachineId(platform = process.platform) {
  if (platform === "darwin") {
    let out;
    try {
      out = execFileSync("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], { encoding: "utf8", timeout: 10_000 });
    } catch (e) {
      throw new Error(`機械の ID を読めない（ioreg）: ${e instanceof Error ? e.message : String(e)}`);
    }
    const m = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(out);
    if (!m || m[1].trim() === "") throw new Error("機械の ID を読めない（ioreg に IOPlatformUUID が無い）");
    return m[1];
  }
  const errors = [];
  for (const f of MACHINE_ID_FILES) {
    try {
      const v = readFileSync(f, "utf8");
      if (v.trim() !== "") return v;
      errors.push(`${f}: 空`);
    } catch (e) {
      errors.push(`${f}: ${e.message}`);
    }
  }
  throw new Error(`機械の ID を読めない（${errors.join(" / ")}）`);
}

/** namePrefix の検証（config の項目と起動 option で同じ）。不正なら投げる。 */
export function assertNamePrefix(v, where) {
  if (typeof v !== "string" || !NAME_PREFIX_PATTERN.test(v)) {
    throw new Error(`${where} は英小文字・数字 1〜16 文字: ${String(v)}`);
  }
  return v;
}

/** key = sha256("bantou-name/v1:" + 機械の ID を小文字にして前後の空白を除いた物) の hex の先頭 10 桁。 */
export function nameKey(machineId) {
  const norm = machineId.trim().toLowerCase();
  if (norm === "") throw new Error("機械の ID が空");
  return createHash("sha256").update(NAME_KEY_SALT + norm).digest("hex").slice(0, NAME_KEY_LENGTH);
}

/** name = [<prefix>-]bantou-server-<key>。prefix は英小文字・数字 1〜16 文字。 */
export function buildServerName(machineId, prefix) {
  const base = `bantou-server-${nameKey(machineId)}`;
  if (prefix === undefined) return base;
  return `${assertNamePrefix(prefix, "name prefix")}-${base}`;
}

/** 登録する名前を決める。prefix は起動 option（--name-prefix）が config の namePrefix より優先。機械の ID が読めない・prefix が不正なら投げる（起動しない）。 */
export function resolveServerName(opts) {
  return buildServerName((opts.machineId ?? readMachineId)(), opts.optionPrefix ?? opts.configPrefix);
}
