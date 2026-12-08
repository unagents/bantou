# 知らせの配送（notice-delivery）の状態の表

知らせ 1 件は held（center が預かる）/ handed（codex に渡した。道・会話の id・時刻・回数を持つ）/ confirmed（記録で本文を見た = 消す）のどれか 1 つ。

| 状態 | 出来事 | 次の状態・動作 |
|---|---|---|
| (新) | message 到着 | held。file に残す。poke |
| held | 待機中で handed が無い・書ける | handed（先に file に残す）。最初の turn の前・中断の後 = terminal、他 = queue（会話の id が要る）。続けて来た短い物は 1 つにまとめる |
| held | 作業中・許可待ち・選択・質問・不明・起動中・停止の依頼の後 | held のまま。停止の依頼 = 眠らせる/リセッションの引継ぎを受け取って止めに掛かった時（resession の onStopping）から。取り消し・終わりで解く |
| held | 起動の指示の turn が終わっていない（指示が記録に出ていない・準備完了でない） | held のまま。指示が届いたと確かめられなくても、待機中が 15 秒続いたら渡す |
| held | adapter が拒否（書きかけ等） | held のまま（理由を log） |
| held（file から戻した） | 最初の poke | 渡していない物（再送でない）は確かめない。再送の物は印つきの本文を記録で見て、在れば confirmed |
| held | 渡す直前 | その会話の記録で同じ本文の行の数を数え、handed に控える（since。file に残す）。数える間に状況が変われば渡さない。会話の id が分からない時は控えず、最初の turn の記録の始めから見る |
| handed | 記録で since より後に同じ本文の行が出た | confirmed（同じ本文を 2 回送っても、前の行で届いた事にしない） |
| handed | 列に入れる command が時間切れ（入っているかもしれない） | held に戻さず handed のまま記録で確かめる。出なければ待機中 15 秒の規則で入れ直す |
| handed | 記録で本文を見た | confirmed |
| handed(queue) | 中断の後の待機中（書きかけ無し） | 1 行（NUDGE_TEXT）を terminal で送り turn を始めさせる（本文は送り直さない） |
| handed(queue) | 待機中が 15 秒続いても記録に無い（nudge 前） | nudge を送る |
| handed(queue, nudge 済み) / handed(terminal) | 待機中が 15 秒続いても記録に無い | held（再送の印、回数 +1）。4 回目で parked（捨てない。起き直した時にまた試す。後ろの物を先に通す） |
| handed(queue) | 別の会話で起きた・渡して 3 秒以上 | 前の会話の記録を見て、無ければ held |
| handed | center の起動し直し | file から戻す。同じ会話の queue は入れ直さず記録を待つ |
| any | 眠り終え | 記録を確かめ、confirmed でない物が在れば起こす |
| transient | 渡せた / 渡せない | 追わず消す / 理由を log して消す |

timer（5 秒、unref）が、起きている session に預かりが在る間だけ置かれ、記録を確かめ直す。session を消す・改名する・眠る・預かりが空になると外れる（起きた時の poke で置き直す）。改名の途中の処理は、残りの変更を先の名前で file に残す。claude の session はこの部品を通らない（stand-in の session だけ）。
