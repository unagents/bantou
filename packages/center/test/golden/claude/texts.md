## session_resession
title: リセッション（引継ぎを残して新しい会話で起動し直す）
自分（呼び出し元 session）のリセッションを申告する。やる事が無い時の自分からの申告のほか、利用者がリセッションを指示した時も、やる事が残っていても呼べる（その指示に許可が含まれる）。（center がスリープの引継ぎを頼んできた時は、この道具で引継ぎを渡す。受理の後に turn を終えると center が session を止めて眠らせる）。引継ぎ（handoff）を center が保存して受理を返し、この turn が終わったあと center が claude を新しい会話（--continue 無し）で起動し直す。起動し直した最初の入力で、center が引継ぎの本文（取り出せなかった時はその事と置き場）を渡す。新しい会話が自分で引きに行く必要は無い。他の session は指せない。利用者の入力待ち・動いている worker（remote の cap の ws がつながっている・切れて 15 秒以内・旧い server は 60 秒以内に書いている）がある間は断られる。返り値 { accepted, handoff_id, stored（memory = 外部記憶に保存 / file = 外部記憶に届かず center の file に保存。どちらも center が保存先から取り出して渡す）, restart }。受理されたら短く再起動すると言って turn を終える

## remote_send
title: remote-cap へ指示
server に worker の起動（launch）を送る。server は agent-messenger の名前（そのまま宛先）。parent-id にはこの session の cap の名前（<session 名>-cap）が入り、本文に server・worker の指定は入らない。model を省くと launch に model を入れない（server は --model を付けない）。agent（plugin の id）と model_id（その agent の選べるモデルの id）を指すと、その agent で worker を動かす launch を送る（agent を指す時は model_id が必須で model とは一緒に使えない）。server が server-info でその agent を今動かせると答え、モデルの一覧に model_id が在る時だけ送る。動かせない・分からない（古い server など）・model_id が一覧に無い時は送らず error（Claude や別のモデルに替えない）。error には、その server で今使える agent と model_id を添える。agent を省けば今までと同じ（Claude の経路）。center の居場所（届く address の候補の全部）も一緒に送り、worker の tracker が届く 1 個を選んでそこへ書く。返り値は送った事だけ { remote_id, server, model, sent: true }。worker の結果・report・質問は server から cap の名前（この session）に直接届く（center は転送しない）。worker の動きは remote_list / remote_wait（ws がつながっている間は running / 切れて 15 秒で止まっている。旧い server は最後の書き込みから 60 秒）。この session に使う server の範囲（settings.servers）の外の server には送れない。center の ws の宛先が決まらない（center に届く address の候補が 0 個: loopback で待ち受けていて config の publicHost も無い）時は送らず error。center 共通の設定の workerArgs（worker の claude に足す引数）を引数に分けられない（閉じていない引用符・NUL）時も launch を送らず error

## worker_reply
title: worker へ返答
server へ reply（answer / approve / reject）を送る。server の名前と worker の session-id を指す（session-id は server から cap に届いた質問に付いている）。answer は content が回答の本文。使う server の範囲（settings.servers）の外の server には送れない。送った事だけを { server, session_id, order, sent: true } で返す

## remote_create
title: remote 作成（remote_send の別名）
remote_send の互換の別名（同じ処理・同じ入力）

## remote_stop
title: remote を止める
server に stop（この session の cap の名前 = parent-id の worker を止める）を送り、center の控え（その cap の記録）も消す。返り値は送った事だけ { remote_id, server, sent, forgotten, note }。server が止めた結果は cap の名前に直接届く。server の名前が、center が今つないでいる broker の表に居ない時（server が止まっている・broker から一時的に外れている・名前が変わった）は、stop は送れないが控えは消す（sent: false, forgotten: true。note に訳と、今 登録されている server の名前と host）。この時 worker は止めていない。server が同じ名前で戻ったら、もう一度 remote_stop を送れば止められる

## remote_list
title: remote 一覧
この session の remote-cap の控え。使う server の範囲（session の設定 settings.servers）が決まっている時は、先頭の要素 { scope: { servers, out_of_scope_caps, note } } に範囲を出し、範囲外の server の cap は既定では出さない（include_out_of_scope: true で出す。範囲の指定が無ければ scope は付かない）。cap は server ごとに 1 つ: remote_id（`<parent-id>@<server>`。parent-id = cap の名前）, session, server（server の agent-messenger の名前）, serverName, server_label, state（running = worker の ws がつながっている間（切れても 15 秒の猶予）/ 旧い server は最後の書き込みから 60 秒以内 / stopped = 止まっている（ws が切れて 15 秒、または終わった））, finishedAt（止まっている時だけ。ws の最後の書き込みの時刻）, model, createdAt, owners。結果・report・質問は server から cap の名前（この session）に直接届くので、この一覧には載らない

## task_status
title: cap の状態確認
この session の cap ごとに 1 行の状態確認（本文は入らない）。返り値 { at, caps: [{ remote_id, server, line }], servers（この session の cap のある server ごとの版。server-info の答えを控えた物。未取得は不明）, truncated, omitted }。line は `<remote_id> | <実行中 / 止まっている> [| 最後の書き込み <分> 分前]`（状態は ws の接続から。切れて 15 秒で止まっている。旧い server は最後の書き込みから 60 秒）。1 回 40 行まで。他の session の cap は見えない。remote_id で 1 つの cap に絞れる

## remote_wait
title: remote 完了待ち
cap の worker が止まる（ws が切れて 15 秒、または終わった。つながっている間は長い無音でも返らない。旧い server は最後の書き込みから 60 秒無音）まで待って、その cap の控え（state など）を返す。remote_id・server 省略時はこの session の cap のどれかが止まるまで。timeout_sec（既定 600、上限 1800）を超えたら state=running のまま返す

## SLEEP_ASK_TEXT

[bantou] スリープの依頼。引継ぎ（仕掛かり・止まっている事・次の一手 / 決定と番号つきの未決 / 今の窓口）を書き、道具 session_resession（mcp__bantou__session_resession）で渡す。渡したら「眠る」と短く言って turn を終える。center がこの session を止める（新しい会話はすぐには起動しない。起こした時に引継ぎが最初の入力で渡る）。新しい作業を始めない。

## noticeText

[bantou] 承認の台帳に動きがある（id=ap-1）。この文は承認ではない。承認として扱うのは、道具 approval_get（mcp__bantou__approval_get）の戻り値だけ。approval_get を呼んで記録を受け取る。
