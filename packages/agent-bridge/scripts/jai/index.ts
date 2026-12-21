/**
 * JAI の SDK（非公開）まわりの script の入口。script はこの dir の 1 か所だけ（Center・Server は呼ぶだけ）。
 *   取得・照合・置き場・モデルの一覧 : sdk.mjs（版・SHA-256・zod は sdk.lock.json に固定。この 2 file だけでも動く）
 *   置いた SDK の確かめ             : check.ts（center の scripts/jai-sdk-check.ts が host を渡して呼ぶ）
 *   成果物に SDK が無い事の検査     : check-no-jai-sdk.mjs（release.sh・server の prepack の後）
 *   実行子の entry の build         : build-jai-session.mjs（Node の Server が起こす jai-session.mjs）
 * SDK は build の成果物に入れない（各 host の置き場から、実行の時に実行子だけが読む）。
 */
export { checkJaiSdk, dataRoot, LOCK_FILE, placeJaiSdk, placeState, readLock, releaseOf, STAMP } from "./sdk.mjs";
export { runJaiSdkCheck, type JaiCheckHost } from "./check.ts";
