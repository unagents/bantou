# bantou

## UI の置き場所

- 画面の共有部品（components / composables / types / api / assets）は `packages/ui/`（Nuxt layer）にある。desktop は `nuxt.config.ts` の `extends: ["../ui"]` で取り込む。共有部品の変更も下の E2E・Review check の対象。
- `packages/ui/` の file は Tauri の package を import しない。`~/tauri`（desktop では `src/tauri/`）経由にする。`@tauri-apps` を import してよいのは `src/tauri/` だけ。
- desktop 側の file から ui の file を参照する時は alias `#bantou-ui` を使う（例: `#bantou-ui/api`）。ui 内では `~/` が利用側 project 基準になるため、ui 内の相対 import に `~/` を使わない（`~/tauri` を除く）。
- `pages/index.vue` の選択・フィルタ・ダイアログ管理は `packages/ui/composables/useSessionBoard.ts`。3 カラムの配置は `pages/index.vue` に残る。

## E2E（Playwright）

Nuxt の dev server + browser 内の Tauri IPC mock で流す（Rust の build・broker・claude は要らない）。browser は Playwright の test 用 browser（chromium）。system の Google Chrome は使わない。

- **流す場所は remote の host（Linux）が標準**。center が動いている Mac（利用者が使っている Mac）で全件や重い処理を流さない。Mac で流してよいのは、軽い spec 1 file を `--workers=1` で確かめる程度。
- **e2e は 1 つの host で 1 本だけ**（同時に 2 本流さない）。同じ host の別の作業 tree と重なる時は `E2E_PORT` を変える。port が塞がっていれば、他の tree の server を掴まずに error で止まる（`reuseExistingServer: false`）。
- ssh で他の host に入って流さない。remote の host での実行は、その host の worker（remote-cap）に預ける。

準備と呼び方（repo の root から）:

1. `bun install` → `(cd packages/protocol && npm run build)` → `bun install`
2. `cd packages/desktop`
3. `bunx playwright install chromium`（user の cache に download。入っていれば何もしない。`bun run e2e` の前段 `pree2e` も同じ物を呼ぶ）
   - **Linux の host は、先に 1 回 system の依存が要る**: 設置者が `sudo bunx playwright install-deps chromium`（sudo が要るので script からは呼ばない）。足りない時は、`playwright install` の警告と、browser 起動時の error（足りない library 名）がそのまま出る。
4. `bun run e2e`（全件）/ `bun run e2e e2e/settings.spec.ts`（file 指定）/ `bun run e2e --last-failed`（前回落ちた物だけ）

env（`playwright.config.ts`）:

| env | 既定 | 意味 |
| --- | --- | --- |
| `E2E_PORT` | 1420 | dev server の port（`nuxt.config.ts` も読む。Tauri の dev は 1420 のまま） |
| `E2E_CHANNEL` | 無し | `chrome` で system の Google Chrome を使う。無しは test 用 chromium |
| `E2E_TIMEOUT` | 60000 | 1 test の上限（ms） |
| `E2E_RETRIES` | 0 | 失敗の再試行の回数。0 = 失敗はそのまま失敗 |
| `E2E_MAX_FAILURES` | 5 | この数だけ落ちたら打ち切る（0 = 打ち切らない） |
| `E2E_WORKERS` | 1 | 並行数 |

出力は tree ごと: `packages/desktop/node_modules/.cache/bantou-e2e/`（`shots/*.png`、`test-results/`）。spec は共有の path（`/tmp` など）に書かない。

## Review check (before release)

- **e2e の全件は review の 1 回だけ**（利用者の決定、2026-12-02）。実装中と再 review は、関係する spec だけ（file 名の指定、`--last-failed`）。
- 公開前は、review で通った物と同じ中身（同じ commit / 同じ tree）なら e2e を流し直さない。
- 共有部品（`packages/ui/`）の変更も対象。
- 画面を変えた時は、`shots/` の画像（`board.png`、`modal.png`、`answered.png`、`session-added.png` など）を自分で見てから report する。
- `bun run typecheck`（`packages/desktop/`）。
- Rust: `bun run build:sidecar`（sidecar binary `src-tauri/binaries/bantou-center-<triple>` が無いと build が失敗する）→ `cd src-tauri && cargo test`。
- center の test は期限つきで流す（止まった test で待ち続けない）: `cd packages/center && env -u BANTOU_SESSION_TOKEN node --import tsx --test --test-timeout=120000 test/*.test.ts`（`--test-timeout` は file の前に置く。後ろに置くと効かない）。

## center sidecar

- `bun run build:sidecar` は `tauri dev` / `cargo` の前に必須。universal mac ビルドは両 darwin triple（`--target`）が要る。`tauri build` は `beforeBuildCommand` で実行する。
- 設定は header の「接続」（この PC の center の ON/OFF と、server の center への接続）と「center」（状態・この PC の center・共通の設定・OpenSpec・リポジトリのタブ。「リポジトリ」はリポジトリの接続（GitHub・Gitea）で、接続の口を持つ center につないでいる時だけ出る）。`settings.json` の `center` キーに保存し、`~/.local/share/bantou/center.json` を書き出す。項目は README 参照。
- center が常駐の server（`bantou-center.app`）の時は、`center.server`（IP。port は変えた時だけ）でつなぐ。center が渡した鍵は `settings.json` の `centerKeys`（平文。鍵を返す command は無い）。手順と移行は `docs/ops/center-server.md`。

## Release / deploy

公開は master-cap が、この Mac（koube。bun / cargo / gh / npm / updater の鍵が揃っている）で、手順を 1 本の script にして background で流す。ssh・sudo は使わない。**手順の入口は `docs/ops/release.md`**（先に `scripts/release-preflight.sh <版>` で流す Mac の条件を見て、`scripts/release.sh --skip-e2e --no-swap <版>` で流す）。下の 2 と食い違う時は `docs/ops/release.md` と `release.sh` の中身が正。JAI は jai-tui の SDK（非公開。公開の依存に書かない）を module として読むが、SDK は成果物に入れず、release にも要らない。release をする session は SDK を取らない・置かない（例外は `docs/ops/release.md` の 1.5 節の版上げの確かめだけ）。`release.sh` は成果物に SDK が入っていない事を `packages/agent-bridge/scripts/jai/check-no-jai-sdk.mjs` で検査する（preflight はその script が在る事を見る）。

0. `packages/protocol/messenger/`（`protocol.json` / `PROTOCOL.md`）を変えた時: protocol の `version` を上げ、`versions.json` を足す（`packages/protocol/test/versions.test.mjs` が見る）。center は同じ protocol version の server としか話さないので、server の公開（1）が先、desktop が後。
1. `packages/server/` を変えた時: desktop は `packages/server/package.json` の version を対の server 版として埋め込む（`build-sidecar.ts`）。develop で `packages/server/package.json` を上げ、server を npm へ出してから desktop を出す（npm に無い版を埋め込むと、center が server に無い版を求めて `failed` になる）。server を出すのは `release.sh` に任せる（その版が npm に無ければ、`npm pack` で作った tgz に JAI の SDK が入っていない事を検査し、同じ tgz を desktop より先に `npm publish` する）。手で出す時も `packages/server` の dir からは publish せず、検査済みの tgz を渡す（`docs/ops/release.md` の 1.4・8 節）。
2. script の中身（develop の新しい clone で）:
   - `bun install` → `(cd packages/protocol && npm run build)` → `bun install` → `git checkout -- bun.lock`
   - `packages/desktop`: `bun run build:sidecar` → `bun run typecheck` → `(cd src-tauri && cargo test)`。center の test（上の期限つきの形）。**e2e は、review で通った物と同じ中身なら流さない**（中身が違う時は、remote の host で流してから）。
   - 版上げ（desktop・center-app・web を同じ版に。8 file: 3 つの `package.json`、`bun.lock` の 3 欄、desktop と center-app の `src-tauri/Cargo.toml`・`Cargo.lock`）→ commit `bantou X.Y.Z`
   - 署名 build: `TAURI_SIGNING_PRIVATE_KEY="$(cat ~/.tauri/bantou-updater.key)" TAURI_SIGNING_PRIVATE_KEY_PASSWORD="" CI=true bun run tauri build` → `scripts/bundle-center-app.sh <dmg>`（dmg に `bantou-center.app` を足す）→ `scripts/make-latest-json.sh`
   - develop を push、main を同じ commit へ、GitHub release（dmg、`bantou.app.tar.gz`、`.sig`、`latest.json`）
   - `scripts/publish-cask.sh X.Y.Z <sha256>` → `Casks/bantou.rb` を commit `bantou X.Y.Z cask` → push
   - clone と成果物を消す
   The updater key (`~/.tauri/bantou-updater.key`, no password) は鍵を持つ Mac の外に copy しない。Gitea `gitea` is a read-only pull mirror, never push there.
   `publish-cask.sh` aborts when the tap file differs by more than version/sha256. When `Casks/bantou.rb` itself changed (lines added or removed), run it by hand with `--force` and check the printed diff.
3. app の入れ替えは master-cap はしない（自分を止める事になる）。利用者が app の「アップデートを確認」、または `/opt/homebrew/bin/brew update` → `/opt/homebrew/bin/brew upgrade --cask bantou`（tap `unagents/tap`。`/usr/local/bin/brew` は使わない）。版は `/Applications/bantou.app/Contents/Info.plist` の `CFBundleShortVersionString`。

Network commands (curl, cargo build, brew, gh, npm publish) need the Bash sandbox off.
