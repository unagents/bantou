# codex の記録と端末の出力の材料

`scenes/*.json` は、実物の codex-cli 0.174.0（macOS、TERM=xterm-256color、2026-12-08）を偽の model で動かして取り、中身を置き換えた物。1 file が 1 場面で、会話の記録（`files`）と端末の byte（`tty`。latin1、届いた区切りのまま）と、した操作（`marks`）を、同じ時計で持つ。

## 取り直し方

codex の版を上げた時は、取り直して `test/agents-codex-*.test.ts` を流す。会話の圧縮の後の使用量（`compact` など）は codex の見積もりなので、取り直すと少し変わる。負荷の高い時に取ると、待つ時間の決まった操作（`wait`）がずれて、期待と違う列になる事がある。

```sh
W=$(mktemp -d)
python3 tools/capture.py "$W"                 # 約 5 分。利用者の ~/.codex と login は使わず、外にも送らない
python3 tools/sanitize.py "$W/raw" scenes     # 残ってはいけない物が在れば失敗する
rm -rf "$W"                                   # raw は repo に入れない
```

## 置き換えた物

- 会話・turn などの id、時刻、裏の command の番号: 作り物の値（順番と間隔は保つ）。
- codex の内蔵の指示、環境の情報、path、設定、道具の引数と出力、error の文: `<removed>` か空。道具の出力は `Process running with session ID <番号>` だけ残す。
- 端末の画面の文字: 続きごとに 1 文字（`x` か `・`）。escape の列はそのまま。OSC は、題名（0）と状態（7501）だけ中身を残す。
- 残した文は、`tools/capture.py` に在る発言と偽の応答、codex が計画の実行を選んだ時に送る `Implement the plan.` だけ。
