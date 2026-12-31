# desktop の release の手順（入口）

bantou の desktop（`bantou.app`・`bantou-center.app`・web の版）を出す時は、この file を上から順に行う。ほかの doc と食い違う時は、この file と `packages/desktop/scripts/release.sh` の中身を正とする。

最終更新: 2026-12-21。

## 0. 先に知っておく事

- **JAI は JAI の SDK（`@jai-tools/agent-sdk`。非公開。native addon と ts）を module として読む。SDK は公開の依存（`package.json`・`bun.lock`）に書かない。** `bun install` は認証の無い host でも通る。SDK は、固定した版（`packages/agent-bridge/scripts/jai/sdk.lock.json` の版と SHA-256）を `packages/agent-bridge/scripts/jai/sdk.mjs` が認証つきの Release（取得元は 1.4 節の言い方で host ごとに設定。公開 repo に書かない）から取って置く（1.4 節）。SDK を置くのは JAI を使う host で、release をする session は SDK を取らない・置かない（下の項と 1.4 節。例外は 1.5 節の SDK の版上げの確かめだけ）。
- **SDK は公開の成果物（npm の package・dmg・`bantou.app.tar.gz`・app）に入れない。** build は SDK も addon も写さない。各 host が、置き場 `${XDG_DATA_HOME:-~/.local/share}/bantou/jai-sdk/<版>/` に取得済みの SDK を、実行の時に実行子の中だけで読む（親の process には読み込まない）。置き場に無い・版が違う host では JAI だけが理由つきで選べない（ほかは普通に動く）。**release では SDK を要らない**: `release.sh` は出来た app・tar に SDK の物が入っていない事を `packages/agent-bridge/scripts/jai/check-no-jai-sdk.mjs` で調べ、server を公開する時は、署名 build の前に server の package を `npm run build` → `npm run check:no-jai-sdk` で調べ、publish の前に publish する tarball（`npm pack` で作る tgz）そのものを同じ検査で調べてから、その tgz を `npm publish` する。入っていれば止まる（1.4 節）。
- center の test は偽の子（`packages/center/test/fixtures/fake-jai-session.mjs`）を使い、本物の JAI へは繋がない。
- SDK の版を上げるかどうかは 1.5 節。上げなければ `packages/agent-bridge/scripts/jai/sdk.lock.json` の版（2026-12-25 時点は 0.10.2）のまま出る。
- **bantou の中での JAI の起動の確かめは、release をする session が自分で行う（画面なし）。** 入れ替えの後、repo の root で `export CENTER_USER=koube` をしてから `docs/ops/jai-setup.md` の 6.1 節の block（`# jai-setup: verify`）を流す。`RESULT: OK`・`exit=0` で済み。利用者に操作を頼まない・誰が行うかを質問しない。center の鍵は script が読む（許可は取り直さない）。通らない時は 6.1 節の表の手を打つ。**ただし SDK の行（`JAI の SDK がこの host に置かれていません`・`JAI の SDK の版`・`壊れている`）の時は、release をする session は表の 3 節を流さない（SDK を取らない・置かない。1.4 節。置くのはその host の管理者）。** その時と、表の手でも通らない時は、出力を報告して終える（release は取り消さない）。
- 今の状態（2026-12-20）: 0.1.115 は公開済み（JAI の設定を model だけにする修正と、auto で動かす修正まで入っている）。次に出す版は 0.1.116 以降。下の例の版は、出す版に読み替える。
- 次の版には、JAI を SDK で動かす修正が入る（上の 4 項）。SDK 0.2.0 からは Project の鍵（`JAI_PROJECT_API_KEY` か jai-tui の `project.json`）が要り、個人の認証の file では動かない（`docs/ops/jai-setup.md`）。
- 主 repo は GitHub `unagents/bantou`。Gitea は読み取り専用の mirror で、push しない。
- Linux の Center を単独で出す時と、既に在る tag へ Mac の成果物を足す時は、この file ではなく `docs/ops/release-by-os.md`（#276）。`release.sh` と preflight は、その版の release か tag が在ると止まる。

## 1. 流す Mac を決める（preflight）

release は、次が揃った Mac で流す: bun・node・npm・cargo・jq・gh（認証済み）、updater の鍵 `~/.tauri/bantou-updater.key`、署名の証明書（keychain）。揃っているかは script が 1 回で見る。

```
packages/desktop/scripts/release-preflight.sh 0.1.116
```

- 読むだけで、repo・remote は変えない。署名の試しは一時 file にだけ行い、消す。
- 末尾が `preflight ok` なら次へ進む。`preflight NG` なら、`NG` の行を直すか、揃った Mac で流す。**NG のまま先へ進まない。**
- 証明書の NG（`keychain に '...' が無い`）は、その Mac では直さない。証明書の作り方と置き場所は `docs/ops/desktop-signing.md` の 4・5 節。updater の鍵と証明書の秘密鍵は、持っている Mac の外へ copy しない。
- 署名の identity の名前は、`~/.config/bantou/signing-identity`（1 行）> 環境の `APPLE_SIGNING_IDENTITY` > `tauri.conf.json` の `signingIdentity`（今は `bantou code signing`）の順で決まる。
- **ad-hoc（`APPLE_SIGNING_IDENTITY=-`）では公開しない**（更新のたびにローカルネットワークの許可が外れる。`docs/ops/desktop-signing.md`）。ad-hoc は下の dry-run の試しにだけ使う。
- ssh 越しでは keychain が開かず署名が失敗する事が在る（`desktop-signing.md` の 4 節の注意。未確認）。画面の Terminal で流すのが確実。
- 確かめた例: `MacBook-Pro2023`（koube）は鍵・道具・gh は ok で、証明書 `bantou code signing` が keychain に無く NG（2026-12-19）。0.1.112・0.1.113 をどの Mac で出したかは、repo に記録が無い。

## 1.4 JAI の SDK の取り方

- 固定: `packages/agent-bridge/scripts/jai/sdk.lock.json` の版と SHA-256。取る元は、host の設定（env `BANTOU_JAI_SDK_REPO`、または `${XDG_CONFIG_HOME:-~/.config}/bantou/jai-sdk-source` の 1 行 `owner/name`。どちらも無ければ何を書くかを示して失敗する。`--tgz` なら不要。名前と token は error・log に出さない）の Release `v<版>` の資産 `jai-tools-agent-sdk-<版>.tgz`（認証が要る）。SDK の中身・型の宣言・認証は、この repo に入れない。
- **release をする session は、SDK を取らない・置かない**（release に SDK は要らない。例外は 1.5 節だけ）。`release.sh` は SDK の取得をせず、出来た成果物に SDK が入っていない事の検査（下）だけを行う。SDK を置くのは、JAI を使う host（Center・Server を動かす host）の管理者。token は `gh` に任せ、script は読まない・出さない。
- repo から center を動かす時・手で build する時は、clone の root で 1 回流す:

```bash
node packages/agent-bridge/scripts/jai/sdk.mjs                       # gh の認証で取って置き場へ置く。置いてあれば何もしない
node packages/agent-bridge/scripts/jai/sdk.mjs --tgz <手元の tgz>     # 手元の物から置く（env JAI_SDK_TGZ でも指せる）。元の file は変えない
node packages/agent-bridge/scripts/jai/sdk.mjs check                 # 置かずに、置いてある・置けるかだけを見る
node packages/agent-bridge/scripts/jai/sdk.mjs --prune               # 置いた後に前の版を消す（既定は前の版を残す）
```

- 置き場: `${XDG_DATA_HOME:-~/.local/share}/bantou/jai-sdk/<版>/`（700）。中は SDK の package、`node_modules/zod`（peer。repo に在ればそれを写し、無ければ npm の registry から版と integrity を固定して取る）、`jai-sdk.record.json`、`models.json`（SDK の `model-catalog.json` を検証して作る）、完了の印 `.jai-sdk.sha256`（最後に書く。無ければ「無い」と同じ）。**`packages/agent-bridge/scripts/jai/sdk.mjs` と `packages/agent-bridge/scripts/jai/sdk.lock.json` の 2 file だけで動く**（repo の無い host は、この 2 file を置いて流す）。同時に 2 つ流すと後の方が「別の process が置いている」で止まる。
- 解決の順（SDK の dir）: env `JAI_SDK_DIR` > この置き場 > 開発用の repo の `.jai-sdk/<版>/`。addon は 設定の path > env `JAI_ADDON_PATH` > 選んだ SDK dir の `native/`。0.1.121 までの app の `Contents/Resources/jai-sdk/` の addon は、SDK の code と版が揃わないので新しい版では使わない。

### 成果物の検査（release.sh が自動で流す）

```bash
node packages/agent-bridge/scripts/jai/check-no-jai-sdk.mjs <成果物の path>...    # app・binary・dir・tgz。入っていれば exit 1
node packages/agent-bridge/scripts/jai/check-no-jai-sdk.mjs --no-sdk <path>...     # 名前と module の path だけ（SDK が手元に無い host・CI）
packages/server: npm run build && npm run check:no-jai-sdk   # server の package の中身（bin・.output・protocol）。release.sh が server の test の直後（署名 build の前）に流す（build は prepack と同じ）
packages/server: npm pack --pack-destination <dir>          # publish する tgz を作る（prepack の nuxt build が走る）。release.sh は <dir> を /tmp/bantou-rel-<版>-out/npm にする
node packages/agent-bridge/scripts/jai/check-no-jai-sdk.mjs <dir>/bantou-<server の版>.tgz   # その tgz を開いて見る（check:no-jai-sdk と同じ検査）
packages/server: npm publish <dir>/bantou-<server の版>.tgz   # 検査した tgz をそのまま出す（tarball を渡すと build し直さない）。dry-run は npm publish --dry-run <tgz>
```

- 見る物: （段 1・常に）`jai-addon*.node`・`jai-addon.version`・`model-catalog.json`・`jai-sdk/`・`.jai-sdk/`・`node_modules/@jai-tools/`、binary の中の SDK の module の path。（段 2・手元に SDK が在る時だけ）SDK の中から取る目印（file の SHA-256・addon の断片・dist の行・モデルの値）。目印は公開 repo に書かず、毎回 SDK から取る。tgz・tar は開いて見る。`.dmg` は開けないので失敗にする（中の `.app` を渡す）。見つかった path と種類だけを出し、目印の値は出さない。

- preflight の `== JAI の SDK（成果物に入れない）` の行が NG の時: 検査の script（`packages/agent-bridge/scripts/jai/check-no-jai-sdk.mjs`）が無いか壊れている。develop の最新を取り直す。release に SDK は要らないので、SDK の取得や `JAI_SDK_TGZ` は preflight・`release.sh` のどちらにも渡さない。
- `SHA-256 が固定の値と違う`: 取った物は消してある。固定の値を手で合わせて通さない。資産が差し替わっていないかを確かめ、報告する。
- 取り消し: 置き場の `<版>/` を消す（JAI だけが使えなくなる）。

## 1.5 JAI の SDK の版を上げる（新しい版へ追従する）

- **この節は、0 節・1.4 節の「release をする session は SDK を取らない・置かない」の例外。** 下の block は、新しい版が在る時だけ、固定（`sdk.lock.json` と `sdk.ts` の `JAI_SDK_PINNED_VERSION`）をその版へ替え、その版の資産を一時 dir へ取り、lock を書いた後に `sdk.mjs check --tgz` で取得物を読み直して lock の SHA-256 と照合し（lock の tag が版と合わない時もここで止まる）、`sdk.mjs place --tgz` で release をする host の置き場（`${XDG_DATA_HOME:-~/.local/share}/bantou/jai-sdk/<版>/`）へ置き、`sdk.mjs check` で置き場を確かめ、agent-bridge の `test/plugins/jai/sdk.test.ts`（固定の版と lock の一致）と center の型・test で確かめる（center の確かめは固定の版の置き場だけを見るので、前の版の置き場では通らない。取得元が未設定・tag（`JAI_SDK_TAG`。`sdk-v<版>` か `v<版>`）が未指定か形が違う・Release を読めない・新しい版が無い・範囲（0.2.x・0.10.x）の外・資産か SHA-256 が無い時は何も取らない）。release.sh と成果物には SDK を入れない事は変わらない（release.sh は SDK を取らず、置き場は clone の外。build は SDK を写さない）。ただし置き場に固定の版の SDK が在ると、成果物の検査（1.4 節）は名前に加えて SDK の中身の目印でも見る（段 2）。
- 版を上げる時は、`packages/agent-bridge/scripts/jai/sdk.lock.json` に加えて `packages/agent-bridge/src/plugins/jai/sdk.ts` の `JAI_SDK_PINNED_VERSION` も同じ値へ替える（test が一致を見る。下の block はこの 2 つを替え、OK の時は 2 つを同じ commit に入れ、NG の時は 2 つとも戻す）。上げた後、各 host で SDK を置き直す（置くまで、その host の JAI だけ「版が違う」で使えない）。

release の前に、develop の最新を取った clone の root で 1 回流す（`bun install` → `(cd packages/protocol && npm run build)` → `bun install` の後）。質問はしない。結果がどれでも、次の節へ進む。

```bash
# release: jai-sdk-update
(
set -u
L=packages/agent-bridge/scripts/jai/sdk.lock.json; T=packages/agent-bridge/src/plugins/jai/sdk.ts
REPO=${BANTOU_JAI_SDK_REPO:-$(head -n1 "${XDG_CONFIG_HOME:-$HOME/.config}/bantou/jai-sdk-source" 2>/dev/null)}; NOW=$(jq -r .version "$L")
[ -n "$REPO" ] || { echo 'jai-sdk: 取得元が未設定（1.4 節。今の版のまま release する）'; exit 0; }
TAG=${JAI_SDK_TAG:-}
[ -n "$TAG" ] || { echo 'jai-sdk: tag が未指定（JAI_SDK_TAG。今の版のまま release する）'; exit 0; }
case "$TAG" in sdk-v*) NEW=${TAG#sdk-v};; v*) NEW=${TAG#v};; *) NEW=;; esac
printf '%s\n' "$NEW" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || { echo "jai-sdk: tag $TAG は sdk-v<版> か v<版> の形でない（今の版のまま release する）"; exit 0; }
[ "$(gh release view "$TAG" -R "$REPO" --json tagName --jq .tagName 2>/dev/null)" = "$TAG" ] || { echo 'jai-sdk: Release を読めない（今の版のまま release する）'; exit 0; }
[ "$(printf '%s\n%s\n' "$NOW" "$NEW" | sort -V | tail -1)" != "$NOW" ] || { echo 'jai-sdk: 新しい版は無い'; exit 0; }
case "$NEW" in 0.2.*|0.10.*) ;; *) echo "jai-sdk: $NEW は範囲（0.2.x・0.10.x）の外。自動では上げない（今の版のまま release する）"; exit 0;; esac
SUM=$(gh release view "$TAG" -R "$REPO" --json assets --jq ".assets[]|select(.name==\"jai-tools-agent-sdk-$NEW.tgz\")|.digest" | sed 's/^sha256://')
[ "${#SUM}" = 64 ] || { echo "jai-sdk: $TAG に SDK の資産か SHA-256 が無い（今の版のまま release する）"; exit 0; }
cp "$L" "$L.old"; cp "$T" "$T.old"
jq --arg v "$NEW" --arg s "$SUM" --arg t "$TAG" '.version=$v|.sha256=$s|.tag=$t' "$L.old" > "$L"
sed "s/^export const JAI_SDK_PINNED_VERSION = \"$NOW\";/export const JAI_SDK_PINNED_VERSION = \"$NEW\";/" "$T.old" > "$T"
W=$(mktemp -d); mkdir "$W/empty"; A="$W/jai-tools-agent-sdk-$NEW.tgz"
gh release download "$TAG" -R "$REPO" --pattern "jai-tools-agent-sdk-$NEW.tgz" --dir "$W"
if (cd packages/agent-bridge && node ../../scripts/test-guard/run.mjs node --import tsx --test test/plugins/jai/sdk.test.ts) && node packages/agent-bridge/scripts/jai/sdk.mjs check --tgz "$A" --dest "$W/empty" && node packages/agent-bridge/scripts/jai/sdk.mjs place --tgz "$A" && node packages/agent-bridge/scripts/jai/sdk.mjs check && (cd packages/center && npm run typecheck && node --import tsx scripts/jai-sdk-check.ts && node --import tsx --test test/jai-*.test.ts test/session-agent-option.test.ts test/agent-store.test.ts); then rm "$L.old" "$T.old"; echo "jai-sdk: OK（$NOW → $NEW。下の commit と push をする）"; else mv "$L.old" "$L"; mv "$T.old" "$T"; echo 'jai-sdk: NG（固定を戻した。今の版のまま release する）'; fi
rm -r "$W"
)
```

- `tag が未指定`・`形でない`・`Release を読めない`・`新しい版は無い`・`範囲の外`: 何もしない。
- `OK`: `git commit -m 'jai sdk を上げる' packages/agent-bridge/scripts/jai/sdk.lock.json packages/agent-bridge/src/plugins/jai/sdk.ts` → `git push origin develop` をしてから 2 節へ。
- `NG`: 固定（`sdk.lock.json` と `sdk.ts`）は戻っている。そのまま 2 節へ進み、落ちた出力を報告に書く。
- `scripts/jai-sdk-check.ts` は、SDK の宣言と center の自前の型（`packages/center/src/agents/jai/sdk-types.ts`）のずれ、SDK の import と addon の読み込み、`model-catalog.json` の形を見る（モデルへは問い合わせない）。

## 2. 出す中身を決める

- 出すのは `origin/develop` の先頭。出したい変更が develop に入っている事を `git log origin/main..origin/develop` で見る。
- `packages/protocol/messenger/` を変えた時: protocol の `version` を上げ、`versions.json` を足す。server の公開が先、desktop が後（`packages/desktop/CLAUDE.md` の Release の 0）。
- `packages/server/` を変えた時: develop で `packages/server/package.json` の版を上げておく。`release.sh` は、その版が npm に無ければ server の test と `npm run build` → `npm run check:no-jai-sdk`（署名 build の前。SDK が入っていれば止まる）、publish の前に `npm pack` → その tgz の検査（同じく止まる）→ 同じ tgz の `npm publish` を desktop の公開より先に行う（npm の login が要る。preflight が見る）。

## 3. 公開の前の test

`release.sh` が clone の中で流すのは `build:sidecar`、`cargo test`、（`--skip-e2e` 無しなら）e2e の全件だけ。center・ui の test と typecheck は流さないので、develop の同じ commit で先に通しておく。

- center: `packages/center` で `npm test`（node の組）と `bun run test:bun`（bun の組）、`npm run typecheck`。流し方の期限つきの形は `packages/desktop/CLAUDE.md`。
  - 前提: clone の直後は `bun install` → `(cd packages/protocol && npm run build)` → `bun install` を先に行う（行わないと `@agent-hand/bantou-protocol` を解決できず落ちる）。bun の組は bun 1.4.2 で通る事を確かめた（mac200、29 pass）。bun 1.3.13 では `node:sqlite` が無い等で bun の組が落ちるが、JAI の修正とは関係しない。
- desktop: `bun run typecheck`。
- e2e: review で通った物と同じ中身なら流さない（`--skip-e2e`）。中身が違う時は、関係する spec か全件を先に流す（標準は remote の Linux host。`packages/desktop/CLAUDE.md` の E2E）。
- bun の版: center の bun の組は bun 1.3.13 では落ち、1.4.4 で通った。`build:sidecar` は 1.4.4 で通り、1.3.13 でも dry-run の build は通った（どちらも 2026-12-19）。repo に bun の版の指定は無い。

## 4. dry-run（公開しない通し）

```
packages/desktop/scripts/release.sh --dry-run --skip-e2e 0.1.116
```

- `/tmp/bantou-rel-0.1.116` に develop を新しく clone し、（server が npm に無ければ server の test と `packages/server` で `npm run build` → `npm run check:no-jai-sdk`）→ 版上げ（8 file）→ 署名 build → dmg に `bantou-center.app` を足す → 成果物に JAI の SDK が入っていない事の検査 → `latest.json` → （server が npm に無ければ `packages/server` で `npm pack` → その tgz の検査）→ push と tap の権限の確かめ（server は同じ tgz で `npm publish --dry-run <tgz>`）、までを行う。push・release・cask の更新はしない。終わると clone を消す。
- 末尾が `dry-run ok: ... nothing was pushed or published` なら通っている。
- 証明書の無い Mac で流れだけ見る時は、先頭に `APPLE_SIGNING_IDENTITY=-` を付ける（ad-hoc。公開には使わない）。この形は `MacBook-Pro2023` で 0.1.113 に対して通った（約 4 分、cargo test 170 passed）。
- clone は `https://github.com/unagents/bantou.git` から取る。git の認証が gh に任せてあれば（`gh auth setup-git`）そのまま通る。
- `/tmp/bantou-rel-<版>` か `-out` が残っていると止まる（前の実行の残り）。中を見てから消す。
- clone と成果物の置き場の親 dir は環境変数 `BANTOU_RELEASE_DIR`（絶対 path。既定 `/tmp`）で替える（例 `BANTOU_RELEASE_DIR=$HOME/rel release.sh ...`）。以下の `/tmp/bantou-rel-<版>` はその dir の下を指す。

## 5. 公開

```
packages/desktop/scripts/release.sh --skip-e2e --no-swap 0.1.116 2>&1 | tee "${BANTOU_RELEASE_DIR:-/tmp}/bantou-release-0.1.116.log"
```

- 時間が掛かるので background で流し、log を見る。e2e を clone の中で流すなら `--skip-e2e` を外す。
- 順: clone → build:sidecar・cargo test（server が npm に無ければ server の `npm test` と、`npm run build` → `npm run check:no-jai-sdk`。入っていれば署名 build の前に止まる）→ 版上げの commit `bantou X.Y.Z` → 署名 build → 成果物に JAI の SDK が入っていない事の検査（入っていれば止まる。1.4 節）→ `latest.json` → （server が npm に無ければ、`packages/server` で `npm pack`（tgz は `/tmp/bantou-rel-<版>-out/npm/`）→ その tgz の検査（入っていれば止まる）→ 同じ tgz を `npm publish`）→ develop を push・main を同じ commit へ早送り → GitHub release（dmg・`bantou.app.tar.gz`・`.sig`・`latest.json`）→ cask（tap の更新と commit `bantou X.Y.Z cask`、push）→ clone を消す。
- `--no-swap` は、公開と後始末までで終わる。付けないと、末尾で app の入れ替え（`sudo -n` と user `koube`、`brew upgrade --cask`）まで行う。app の中の session から流す時は、自分を止める事になるので必ず `--no-swap` を付ける。
- commit の名義は script が clone の中で `claude.cli <claude.cli@local.host>` にする。commit の末尾に足す行は `~/.config/bantou/release-trailer`（在れば）。
- 証明書つきの署名にした時、script は build の後で app の DR を見て、`cdhash`（ad-hoc）のままなら止まる。

## 6. 公開の後の確かめ

```
gh release view v0.1.116 -R unagents/bantou --json assets,targetCommitish --jq '{target:.targetCommitish,assets:[.assets[].name]}'
curl -fsSL https://github.com/unagents/bantou/releases/latest/download/latest.json | jq -c '{version,pub_date}'
gh api 'repos/unagents/homebrew-tap/contents/Casks/bantou.rb?ref=main' --jq .content | base64 -d | grep -E '^ *(version|sha256) '
git ls-remote origin refs/heads/develop refs/heads/main refs/tags/v0.1.116
```

- 資産が 4 つ（dmg・`bantou.app.tar.gz`・`.sig`・`latest.json`）、`latest.json` と tap の版が出した版、main と tag が版上げの commit、develop がその 1 つ先（cask の commit）である事。

## 7. app の入れ替え

- `--no-swap` で出した時は、利用者が app の「アップデートを確認」、または `/opt/homebrew/bin/brew update` → `/opt/homebrew/bin/brew upgrade --cask bantou`（tap `unagents/tap`。`/usr/local/bin/brew` は使わない）。
- 入った版は `/Applications/bantou.app/Contents/Info.plist` の `CFBundleShortVersionString`。
- **app を上げた後に、JAI を使う host で、その host の管理者が SDK を置く**（release をする session は置かない。0・1.4 節。置き方は `node packages/agent-bridge/scripts/jai/sdk.mjs`、手順は 1.4 節と jai-setup.md の 3 節）。app には SDK が入らないので、置くまで JAI だけが使えない（ほかは普通に動く）。置いた後、center は次の確かめ（agents の一覧の入口）で JAI を使えると読む。center の起こし直しは要らない（動かして確かめた。画面の更新は要る）。0.1.121 までの app から上げる利用者は、app を上げただけでは JAI が使えなくなる（旧い app の addon は新しい版では使わない）ので、この 1 手が要る。

## 8. 途中で止まった時

- **push の前に止まった**: script が clone と成果物を消す。原因を直して、同じ版で流し直せる。remote は変わっていない。
- **`npm publish` で止まった**（log の最後の `== ` の段が `npm publish server <server の版>`）: `npm publish` は取り消せないので、script はその前から push の後と同じ扱いにし、`failed after push` と出して clone（`/tmp/bantou-rel-<版>`）と成果物（`-out`。検査済みの tgz は `/tmp/bantou-rel-<版>-out/npm/bantou-<server の版>.tgz`）を残す。remote（develop・main）はまだ変わっていない。同じ版で流し直さず、clone の root で続きを手で行う:
  1. 落ちた理由（npm の login・network 等）を直し、`npm view bantou@<server の版> version` で既に出ていないかを見る（版が返れば出ている。2 を飛ばす）。
  2. `(cd packages/server && npm publish /tmp/bantou-rel-<版>-out/npm/bantou-<server の版>.tgz)`。release.sh が検査した tgz をそのまま出す。`npm pack` し直さない・`packages/server` の dir から `npm publish` しない（dir から出すと、検査していない物を build し直して出す）。
  3. `git log -1 --format=%s` が `bantou <版>`（版上げの commit）である事を見てから、`git push origin develop` → `git push origin "$(git rev-parse HEAD):refs/heads/main"`。
  4. 後は下の「push の後に止まった」と同じ（`gh release create` から）。
- **push の後に止まった**（`push develop` の段から後）: clone は `/tmp/bantou-rel-<版>`、成果物は `-out` に残る。同じ版で流し直さない（develop は既にその版）。log の最後の `== ` の段から、残りを手で行う（`gh release create`、`publish-cask.sh <版> <dmg の sha256>`、`Casks/bantou.rb` の commit と push）。
- `publish-cask.sh` は、tap の file が版と sha256 以外で違うと止まる。`Casks/bantou.rb` の行を足し引きした時だけ `--force` で手で流し、出た差分を見る。
- 公開した版は取り消さない。直しは次の版で出す。

## 9. 確かめていない事（2026-12-20）

- SDK を置き場へ置く形（`packages/agent-bridge/scripts/jai/sdk.mjs`）と成果物の検査は、合成の tgz でだけ確かめた。実物の SDK での確かめ・`release.sh` の dry-run（`tauri build` の app への検査）は流していない。
- `release.sh` の `--no-swap` の分岐と、証明書つきの署名の段は、dry-run では通らないので、この整備の中では流していない（`bash -n` と dry-run の通しまで）。
- 0.1.112・0.1.113 を出した Mac と、その署名が証明書つきか。
- 自己署名の証明書で、ローカルネットワークの許可が更新をまたいで保たれるか（`desktop-signing.md` の 3 節）。

## 関係する file

- `packages/desktop/scripts/release-preflight.sh`: 流す Mac の条件を見る。
- `packages/agent-bridge/scripts/jai/sdk.mjs`・`packages/agent-bridge/scripts/jai/sdk.lock.json`: JAI の SDK を置き場へ置く script と、版・SHA-256・zod の固定。`packages/agent-bridge/scripts/jai/check-no-jai-sdk.mjs`: 成果物に SDK が入っていない事の検査。
- `packages/desktop/scripts/release.sh`: release の本体。
- `packages/desktop/scripts/bundle-center-app.sh`・`make-latest-json.sh`・`publish-cask.sh`: `release.sh` が呼ぶ。
- `docs/ops/desktop-signing.md`: 署名の証明書。
- `packages/desktop/CLAUDE.md`: E2E、review、release の決まり。
- `docs/ops/jai-agent-cleanup.md`: JAI の保存済みの `agent`・`project` の見直しと cleanup（release の条件ではない）。
