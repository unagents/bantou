# JAI の agent: 保存済みの `agent`・`project` の確かめと cleanup

- 対象: 稼働環境（mac200）で release をする session。利用者に作業を頼まずに、この file だけで行える形にしてある。
- 決定の経緯は `docs/jai-agent-decisions.md`。

## 0. 先に知っておく事

- 0.1.114 より後の版から、JAI の設定は、ほかの agent と同じく model だけになる。`agent`（会話する JAI の agent の id）は code の定数（`packages/center/src/agents/jai/options.ts` の `JAI_DEFAULT_AGENT_ID`）で固定し、`project`（Studio の project）は橋へ渡さない。
- **cleanup は release の条件ではない。** 新しい center は、保存済みの `agentConfig` に `agent`・`project` が残っていても読まない（`launch.ts` の `jaiStartOf`。test は `packages/center/test/jai-adapter.test.ts`）。残っていても動きは変わらず、画面にも出ない（画面は center の `options` に在る鍵だけを出す）。cleanup は、後で file を見た人が迷わないようにする為だけに行う。
- **1 節の確かめが 0 件なら、2 節以降は何もしない。**
- 2026-12-19 に mac200 を読み取りだけで見た結果: `sessions.json`（12 件、全部 claude）、`agent-sessions.json`（JAI 1 件、`agentConfig` 自体が無い）、`agents.json`（JAI 1 件、鍵は `color`・`createdAt`・`home`・`id`・`kind`・`method`・`name`）。JAI の `agent`・`project` の指定は 0 件だった。
- その後に 0.1.113・0.1.114 の画面から JAI の `agent`・`project` を保存していれば、残り得る。release の前に 1 節で見直す。

## 1. 残っているかを確かめる（読み取りだけ。center は止めない）

- 保存先は center の `--config` の file と同じ dir。mac200 では `/Users/koube/.local/share/bantou`（`ps` で center の引数の `--config` を見て、違えば `D` を合わせる）。
- この dir は利用者 `koube` の物。`koube` 以外で流す時は `AS=(sudo -n -u koube)` にする。
- 値は出さない（件数だけを出す）。`jq` が要る。

```
# jai-cleanup: check
D=/Users/koube/.local/share/bantou
AS=()   # koube 以外で流す時: AS=(sudo -n -u koube)
CHK='[.[] | select(.agent == "jai" and ((.agentConfig // {}) | type == "object" and (has("agent") or has("project"))))] | length'
for f in sessions.json agent-sessions.json; do
  if "${AS[@]}" test -f "$D/$f"; then echo "$f: $("${AS[@]}" jq "$CHK" "$D/$f")"; else echo "$f: 無い"; fi
done
```

- 2 つとも `0`（または「無い」）なら、消す物は無い。ここで終わる。
- JAI の session は `agent-sessions.json` に入る（claude 以外の session の置き場）。`sessions.json` は念の為に見ている。
- `agents.json`（名前つきの agent）と `center-settings.json` に、JAI の `agent`・`project` を書く code は無い（`agentConfig` を持つのは session の記録だけ）。

## 2. cleanup（1 節が 1 件以上の時だけ）

- **center を止めてから行う。** center は保存の時に file 全体を書き直す（`packages/center/src/store.ts` の `save`）ので、動いている間に手で直すと、次の保存で元に戻り得る。
- 止め方と起こし方は `docs/ops/center-server.md` の「止める・起動し直す」。app の入れ替え（`docs/ops/release.md` の 7 節）で center が止まっている間に行うと、止める回数が増えない。
- bantou の中の session から center を止めると、自分の session も止まる。その形でしか流せない時は、cleanup はしない（0 節のとおり、しなくても動きは変わらない）。
- 消す鍵は、`agent` が `jai` の記録の `agentConfig.agent` と `agentConfig.project` だけ。`model` などほかの鍵と、JAI 以外の記録は変えない。空になった `agentConfig` は鍵ごと外す。
- 消す前に、同じ dir へ控え（`.bak-<日時>`）を取る。

```
# jai-cleanup: fix（center を止めてから）
D=/Users/koube/.local/share/bantou
AS=()   # koube 以外で流す時: AS=(sudo -n -u koube)
TS=$(date +%Y%m%d-%H%M%S)
CHK='[.[] | select(.agent == "jai" and ((.agentConfig // {}) | type == "object" and (has("agent") or has("project"))))] | length'
FIX='map(if .agent == "jai" and (.agentConfig | type) == "object" then (.agentConfig |= del(.agent, .project)) | (if .agentConfig == {} then del(.agentConfig) else . end) else . end)'
for f in sessions.json agent-sessions.json; do
  "${AS[@]}" test -f "$D/$f" || continue
  "${AS[@]}" cp -p "$D/$f" "$D/$f.bak-$TS"
  "${AS[@]}" sh -c 'umask 077; jq "$1" "$2" > "$2.cleanup.tmp" && mv "$2.cleanup.tmp" "$2"' sh "$FIX" "$D/$f"
  echo "$f: 記録 $("${AS[@]}" jq length "$D/$f.bak-$TS") → $("${AS[@]}" jq length "$D/$f") 件、残り $("${AS[@]}" jq "$CHK" "$D/$f")"
done
```

## 3. cleanup の後の確かめ

- 上の出力で、file ごとに記録の件数が前後で同じ、残りが `0` である事。
- center を起こし、画面で session の一覧が前と同じに出る事。JAI の session の設定に model だけが出る事。
- 元に戻す時: center を止め、`cp -p "$D/<file>.bak-<日時>" "$D/<file>"`。
- 控え（`.bak-<日時>`）は、確かめが済んだら消してよい（消す前に中身の日時を見る）。

## 4. 確かめた事・確かめていない事（2026-12-19）

- 確かめた: 1 節・2 節の `jq` の式は、見本の file（JAI で `agent`・`project`・`model` を持つ記録、`project` だけの記録、`agentConfig` の無い記録、codex で `project` を持つ記録、`agent` の無い記録）で、JAI の 2 件だけが直り、ほかは変わらなかった。
- 確かめていない: mac200 でこの手順を流す事（0 件だったので、cleanup は流していない）。mac200 の同じ dir のほかの json（`center-settings.json`・`center.json`・`center-server.json` など）の中身と、desktop 側（画面）の保存。画面側の src に `agent`・`project` の直書きは無い（code の読み取り）。
