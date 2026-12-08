# 知らせの配送（notice-delivery）の状態の表

知らせ 1 件は held（center が預かる）/ handed（codex に渡した。道・会話の id・時刻・回数を持つ）/ confirmed（記録で本文を見た = 消す）のどれか 1 つ。

| 状態 | 出来事 | 次の状態・動作 |
|---|---|---|
| (新) | message 到着 | held。file に残す。poke |
| held | 待機中で handed が無い・書ける | handed（先に file に残す）。最初の turn の前・中断の後 = terminal、他 = queue（会話の id が要る）。続けて来た短い物は 1 つにまとめる |
| held | 作業中・許可待ち・選択・質問・不明・起動中・停止後 | held のまま |
| held | adapter が拒否（書きかけ等） | held のまま（理由を log） |
| held（file から戻した） | 最初の poke | 記録に在れば confirmed。無い・確かめられない → 通常の held |
| handed | 記録で本文を見た | confirmed |
| handed(queue) | 中断の後の待機中（書きかけ無し） | 1 行（NUDGE_TEXT）を terminal で送り turn を始めさせる（本文は送り直さない） |
| handed(queue) | 待機中が 15 秒続いても記録に無い（nudge 前） | nudge を送る |
| handed(queue, nudge 済み) / handed(terminal) | 待機中が 15 秒続いても記録に無い | held（再送の印、回数 +1）。4 回目で parked（捨てない。起き直した時にまた試す。後ろの物を先に通す） |
| handed(queue) | 別の会話で起きた・渡して 3 秒以上 | 前の会話の記録を見て、無ければ held |
| handed | center の起動し直し | file から戻す。同じ会話の queue は入れ直さず記録を待つ |
| any | 眠り終え | 記録を確かめ、confirmed でない物が在れば起こす |
| transient | 渡せた / 渡せない | 追わず消す / 理由を log して消す |

timer（5 秒、unref）が handed の間、記録を確かめ直す。
