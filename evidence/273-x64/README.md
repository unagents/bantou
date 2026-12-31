# #273 x64 の受入（非特権）

PR #277 の固定 commit `83f64f212bc5d907c02730e3bee11931ea509529` を、Linux x86_64 で確かめる為の最小 fixture。この枝は同 commit に `evidence/273-x64/` だけを足した物で、merge しない。

**この fixture はまだ 1 度も流していない。** 構文検査と、asset・生成物の sha256 の照合だけを済ませた。fixture が原因で止まった時は、製品の不合格と分けて報告する。

## 使う物

- root、sudo、container は使わない。実行 user の systemd（`systemctl --user`）で動かす。
- 事前に要る物: node 22 以上と npm、git、curl、`systemctl --user` が使える login。無ければ `prepare.sh` が理由を出して止まる。その時は権限や設定を変えず、止まった事を報告する。
- 通信先: `github.com`（公開 Release の asset。認証なし）と `registry.npmjs.org`（隔離 registry に使う verdaccio 6.11.6）。
- 空き容量: 約 2 GB（見込み）。
- 本番との分離:
  - HOME、config、state、npm の cache、log は全部、渡した作業 dir の下。
  - port は 127.0.0.1 の 17910（center）と 14873（registry）。
  - `brokerUrl` は閉じた port なので、実の broker と実の center の一覧に載らない。
  - unit は `$XDG_RUNTIME_DIR/systemd/user/fx273-center.service`。終わると script が消す。

## 手順

```bash
git clone --depth 2 --branch evidence/273-x64-fixture https://github.com/unagents/bantou.git bantou-273-x64
cd bantou-273-x64
W="$HOME/fx273"                                   # 新しい dir。在れば prepare.sh が断る
bash evidence/273-x64/prepare.sh "$W"
bash evidence/273-x64/accept.sh "$W" upgrade
bash evidence/273-x64/accept.sh "$W" outage       # 2 分強。upgrade と同時には流さない
```

## 期待結果

両方とも `結果: FAIL 0 件` と終了 0。

| mode | 見る事 | 期待 |
|---|---|---|
| upgrade | `restart` だけの版上げ | 0.1.130 → 0.1.131。MainPID が替わり、config と目印の file の sha256 は同じ |
| upgrade | 停止 3 回 | 毎回、center の `終了開始: SIGTERM` と `終了` が 1 件ずつ。停止前に居た process の残りも cgroup の残りも 0 |
| upgrade | 固定版 0.1.130 | registry の latest が 0.1.131 でも、2 回の restart で 0.1.130 のまま |
| outage | 版の確定の直後に registry を停止 | 0.1.131 を確定した後、旧版の起動 0、新版の起動 0、最後は `failed`。arm64 では約 125 秒で、npm の失敗は `ETARGET` が 1 回と `ECONNREFUSED` |
| outage | registry の復帰後 | 0.1.131 で起動 |

arm64 の試験では、固定版の停止の瞬間に process が 1 件見えた回があった（再現せず、正体は未確認）。停止で残りが出た時は、script が出す `ps` の行を報告に付ける。

## 報告に付ける物

2 つの mode の標準出力と、`$W/run-upgrade/center.log`、`$W/run-outage/center.log`。token は試験用の固定値で、秘密ではない。

## この試験で見ない事

- `User=` / `Group=` の行。user の systemd では使えないので外して流す。system unit としての起動は arm64 でだけ確かめた。
- SIGKILL 後の起こし直し、二重起動（73）、壊れた config と改変した binary（78）。arm64 でだけ確かめた。
- 公開 npm からの取得。

## 後片付け

script は終わる時に unit と registry を止めて消す。残るのは `$W` と clone だけ。中を確かめてから消す。

## SHA256SUMS

- `SHA256SUMS`: この dir の file。
- `SHA256SUMS.assets`: Release の asset。`prepare.sh` が照合する。
- `SHA256SUMS.packages`: 組み立てた npm package の全 file。arm64 の試験で使った物と同じ値。`prepare.sh` が照合する。
