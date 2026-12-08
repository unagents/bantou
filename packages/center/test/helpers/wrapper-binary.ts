/** pty wrapper の debug 版を、無ければ作って path を返す。test file は並んで走るので、他の file が作っている最中でも cargo の lock で完成を待つ。 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function ensureWrapperBinary(): string {
  const crate = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "pty-wrapper");
  const bin = process.env.BANTOU_PTY_WRAPPER ?? join(crate, "target", "debug", "bantou-pty-wrapper");
  if (process.env.BANTOU_PTY_WRAPPER) return bin;
  // 在っても作りかけかもしれない（別の file が build 中）ので、無い時だけでなく常に cargo を通す（最新なら即終わる）
  const r = spawnSync("cargo", ["build", "--manifest-path", join(crate, "Cargo.toml")], { stdio: "inherit" });
  if (r.status !== 0 || !existsSync(bin)) throw new Error("wrapper を build できない");
  return bin;
}
