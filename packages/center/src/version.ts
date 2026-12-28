// package.json は静的に import する（bun build --compile の binary は実行時に package.json を読めない。bundle に入れる）。
// tsc は型検査だけ（noEmit）。center の実行は tsx か bun build --compile の binary で、dist は作らない。
import pkg from "../package.json" with { type: "json" };

/**
 * center の package の版（package.json の version）。配っている app の版とは別の番号で、release のたびには上がらない。
 * 使うのは MCP の serverInfo だけ。利用者に見せる版・更新の有無の判定には appVersion を使う。
 */
export function packageVersion(): string {
  return (pkg as { version?: string }).version ?? "0.0.0";
}

const APP_VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

/** 版が分からない時に、空に出来ない欄（CenterUpdate.currentVersion）へ出す文。数の版として読めないので、更新の有無の判定では「新しい版は無い」になる。 */
export const UNKNOWN_VERSION = "不明";

/**
 * この center を同梱して配っている app（bantou.app / bantou-center.app。GitHub の release の tag と同じ番号）の版。
 * sidecar の build（packages/desktop/scripts/build-sidecar.ts）が `bun build --compile --env=BANTOU_PAIR_*` で埋め込む。
 * 埋め込みの無い center（開発で直に動かす・build:bin）は undefined（分からない）。package.json の版で代えない。
 * 注意: bun の埋め込みは `process.env.BANTOU_PAIR_APP_VERSION` というリテラルを置き換えるので、この参照は変えない。
 */
export function appVersion(opts: { envValue?: string | undefined } = {}): string | undefined {
  const v = "envValue" in opts ? opts.envValue : process.env.BANTOU_PAIR_APP_VERSION;
  return v !== undefined && APP_VERSION.test(v) ? v : undefined;
}

const UPDATE_PUBKEY = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * 更新の manifest の署名を検証する公開鍵（Tauri updater の .pub の中身。base64 の 1 行）。docs/ops/update-contract.md 8.9。
 * Linux の build（scripts/build-linux.ts）が `bun build --compile --env=BANTOU_PAIR_*` で埋め込む。実行の時に file や release から読まない。
 * 埋め込みの無い center は undefined（更新の確認は使えない）。
 * 注意: bun の埋め込みは `process.env.BANTOU_PAIR_UPDATE_PUBKEY` というリテラルを置き換えるので、この参照は変えない。
 */
export function updatePubkey(opts: { envValue?: string | undefined } = {}): string | undefined {
  const v = "envValue" in opts ? opts.envValue : process.env.BANTOU_PAIR_UPDATE_PUBKEY;
  return v !== undefined && v.length <= 4096 && UPDATE_PUBKEY.test(v) ? v : undefined;
}
