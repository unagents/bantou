/**
 * JAI の SDK（非公開）まわりの入口。取得・照合・catalog の生成・対象別の staging・build への組み込みは、全部ここから呼ぶ。
 *   取得と照合 : sdk.mjs（版と SHA-256 は sdk.lock.json に固定。実物は repo に入れない）
 *   catalog    : models.ts（offline で src/plugins/jai/models.json を作る。値は commit しない）
 *   staging    : stage.ts（対象の OS / CPU の addon だけを選んで写す）
 *   build      : jaiBuild()（center の build-bin・desktop の build-sidecar は、これを呼ぶだけ）
 */
import { jaiBuildArtifact, jaiBuildDefine, stageJaiAddon, type JaiArtifact, type JaiBuildHost } from "./stage.ts";

export { checkJaiSdk, isPlaced, placeJaiSdk, readLock, releaseOf, ROOT, LOCK_FILE, STAMP } from "./sdk.mjs";
export { buildJaiModels, JAI_GITIGNORE_LINE } from "./models.ts";
export { runJaiSdkCheck, type JaiCheckHost } from "./check.ts";
export { jaiBuildArtifact, jaiBuildDefine, jaiTargetAddonName, stageJaiAddon, JAI_ABSENT_FILE, JAI_REQUIRE_ENV, type JaiArtifact, type JaiBuildHost } from "./stage.ts";

export type JaiBuild = {
  artifact: JaiArtifact | null;
  /** `bun build` に足す引数（SDK が無ければ空） */
  define: string[];
  /** compile の後に、addon と版を outDir へ写す（SDK が無ければ前の addon を消す） */
  stage: (outDir: string, options?: { mark?: boolean }) => void;
};

/** build に組み込む 1 つの関数。compile の前に対象の addon が揃っている事を確かめる。 */
export function jaiBuild(host: JaiBuildHost, target?: string): JaiBuild {
  const artifact = jaiBuildArtifact(host, target);
  return { artifact, define: jaiBuildDefine(host, artifact), stage: (outDir, options = {}) => stageJaiAddon(host, outDir, artifact, { target, ...options }) };
}
