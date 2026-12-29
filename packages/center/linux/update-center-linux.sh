#!/usr/bin/env bash
# Linux の center（<bin-dir>/bantou-center。Go 版 supervisord の program「center」が起こす）を、手元に在る新しい binary に入れ替える。
#   update-center-linux.sh apply --version X.Y.Z --binary <file> --sha256 <64 桁の hex> [--working <session 名をカンマ区切り>]
#   update-center-linux.sh recover
#   update-center-linux.sh recover-pre    （systemd の unit が supervisord を起こす前に呼ぶ）
#   update-center-linux.sh recover-post   （systemd の unit が supervisord を起こした後に呼ぶ）
#
# macOS の入れ替え役（packages/center-app/scripts/update-center.sh）と同じ status.json（schema 1、state の名前）・lock・終了 code を使う。
# この file が扱うのは、検査済みの file を固定 path に置き換える所だけ。manifest の取得と署名の検証は呼ぶ側（packages/center/src/update-linux.ts が update-fetch.ts の createFetchUpdate を使う）。
#
# apply の順（括弧は status.json の state）:
#   検査（checking）→ <bin-dir>/.bantou-center.stage に写す（staging）→ supervisord ctl stop center（stopping。ここから session が止まる）
#   → 今の binary を .bantou-center.prev に hard link し、stage を rename で bantou-center に置く（replacing。file が無い瞬間を作らない）
#   → ctl start center（starting。stop 直後に断られた start は限定回数やり直し、成否は Running で見る）→ Running が続く事と hash を見る（verifying）→ succeeded
#   止める前の失敗は failed（center は動いたまま）。止めた後の失敗は rolling_back → rolled_back、戻せなければ rollback_failed。
# recover: 途中で死んだ apply の後始末。.bantou-center.prev が在れば、それを bantou-center に rename で戻す（確かめ終わっていない新しい
#   binary を使わない）。戻した後、ctl start center（apply と同じ限定のやり直し）で起こし、
#   Running を確かめられた時だけ rolled_back。supervisord が応答しない・起こせない時は、binary は戻っているが起動は未確認なので
#   rollback_failed（exit 1）。誰がいつ呼ぶかは未決定。
# 終了 code: 0 = succeeded（recover は、戻して center が Running と確かめたか、する事が無い）、1 = failed・rolled_back・rollback_failed、2 = state dir を使えない・引数の誤り、
#   3 = 別の更新が動いている。
#
# sudo・systemctl を使わない。実行 user（既定 bantou）として流す。macOS の bash 3.2 でも動く（test のため）。
# "$NAME" の直後に全角の文字を続けない（bash 3.2 は変数名の続きと読む）。必ず ${NAME} と書く。
set -u
umask 077
export LC_ALL=C

# 既定は #203 の固定配置（docs/ops/center-linux.md）。試験の時だけ環境変数で変える。
BIN_DIR="${BANTOU_UPDATE_BIN_DIR:-/opt/bantou/bin}"
HOME_DIR="${BANTOU_UPDATE_HOME:-/opt/bantou/center}"
SUPERVISORD="${BANTOU_UPDATE_SUPERVISORD:-${BIN_DIR}/supervisord}"
CONF="${BANTOU_UPDATE_CONF:-${HOME_DIR}/supervisor/supervisord.conf}"
STATE_DIR="${BANTOU_UPDATE_STATE_DIR:-${HOME_DIR}/.local/state/bantou-center/center-update}"
TIMEOUT="${BANTOU_UPDATE_TIMEOUT:-60}"
SETTLE="${BANTOU_UPDATE_SETTLE:-3}" # Running が続くのを見る秒
BEAT="${BANTOU_UPDATE_BEAT:-60}"
PROGRAM="center"
STOP_WAIT=30 # supervisord の stopwaitsecs=20 より長く
RETRY_TIMEOUT=10 # recover-post の確かめ直し（前回が rollback_failed）で待つ上限の秒

TARGET="${BIN_DIR}/bantou-center"
STAGE="${BIN_DIR}/.bantou-center.stage"
PREV="${BIN_DIR}/.bantou-center.prev" # 在る間は「入れ替えたが確かめ終わっていない」
BAK="${BIN_DIR}/.bantou-center.bak"   # 成功した更新の 1 つ前（1 世代）

CMD="${1:-}"
[ $# -gt 0 ] && shift
NEW_VERSION=""
BINARY=""
SHA256=""
WORKING=""
ARG_ERR=""
while [ $# -gt 0 ]; do
  case "$1" in
    --version | --binary | --sha256 | --working)
      if [ $# -lt 2 ]; then
        ARG_ERR="引数 ${1} の値が無い"
        break
      fi
      case "$1" in
        --version) NEW_VERSION="$2" ;;
        --binary) BINARY="$2" ;;
        --sha256) SHA256="$2" ;;
        --working) WORKING="$2" ;;
      esac
      shift 2
      ;;
    *)
      ARG_ERR="知らない引数: ${1}"
      break
      ;;
  esac
done
case "$CMD" in
  apply | recover | recover-pre | recover-post) ;;
  *)
    sed -n '2,6p' "$0" >&2
    exit 2
    ;;
esac

# ---- 記録（log と status.json。update-center.sh と同じ形） ----

# cap <変数名> <command...>: command の stdout の 1 行目を変数に入れる。コマンド置換の代わりに使う。
# bash 5.2 は、コマンド置換を展開している最中に来た signal の trap を構文誤り（unexpected EOF）で落とし、その signal を失う
# （bash 5.2.21 で実測。TERM を 1 回ずつ 30 回送って 14 回）。TERM を受ける区間（apply の trap から成功の直前まで）で通る所では
# コマンド置換を使わず、cap と SECONDS を使う。cap に渡す command の中で cap を呼ばない（同じ file を使う）。
cap() {
  local __n="$1" __l=""
  shift
  "$@" >"$CAP" 2>/dev/null
  IFS= read -r __l <"$CAP" || true
  printf -v "$__n" '%s' "$__l"
}
lower_hex() { printf '%s' "$1" | tr 'A-F' 'a-f'; }
log_bytes() { wc -c <"$LOG" | tr -d ' '; }
say() {
  local t=""
  cap t date '+%Y-%m-%d %H:%M:%S'
  echo "${t} $*"
}
now_iso() { date -u '+%Y-%m-%dT%H:%M:%SZ'; }
json_str() {
  printf '"'
  printf '%s' "$1" | tr '\n\r\t' '   ' | tr -d '\000-\037\177' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr -d '\n'
  printf '"'
}
sessions_json() {
  local IFS=, s out=""
  set -f
  for s in $1; do
    if [ -n "$s" ]; then out="${out:+${out},}$(json_str "$s")"; fi
  done
  set +f
  printf '[%s]' "$out"
}
write_status() {
  local tmp="${STATUS}.tmp.$$" s="" f="" t="" u="" m=""
  WROTE_AT="$SECONDS"
  cap s json_str "$STATE"
  cap f json_str "$OLD_VERSION"
  cap t json_str "$NEW_VERSION"
  cap u now_iso
  cap m json_str "$MESSAGE"
  {
    printf '{"schema":1,"state":%s,"from":%s,"to":%s,' "$s" "$f" "$t"
    printf '"startedAt":"%s","updatedAt":"%s","pid":%s,' "$STARTED_AT" "$u" "$$"
    printf '"message":%s,"workingSessions":%s}\n' "$m" "$WORKING_JSON"
  } >"$tmp" && mv -f "$tmp" "$STATUS"
}
put_status() {
  STATE="$1"
  MESSAGE="${2:-}"
  say "state: ${STATE}${MESSAGE:+（${MESSAGE}）}"
  write_status
}
beat() {
  if [ "$FINAL" = 0 ] && [ $((SECONDS - WROTE_AT)) -ge "$BEAT" ]; then write_status; fi
}
finish() {
  FINAL=1
  put_status "$@"
}
# status_field <key>: 今の status.json の文字列の値。
status_field() { sed -n 's/.*"'"$1"'":"\([^"]*\)".*/\1/p' "$STATUS" 2>/dev/null | head -1; }

# ---- lock（update-center.sh と同じ。1 行目が pid、2 行目がその process の開始の時刻） ----

mtime_of() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null; }
proc_start() { TZ=UTC ps -o lstart= -p "$1" 2>/dev/null | awk '{$1=$1; print}'; }
lock_text() { printf '%s\n%s\n' "$$" "$(proc_start $$)"; }
lock_alive() {
  local pid start now
  pid="$(printf '%s\n' "$1" | sed -n 1p)"
  start="$(printf '%s\n' "$1" | sed -n 2p)"
  case "$pid" in "" | 0* | *[!0-9]*) return 1 ;; esac
  kill -0 "$pid" 2>/dev/null || return 1
  now="$(proc_start "$pid")"
  [ -z "$start" ] || [ -z "$now" ] || [ "$now" = "$start" ]
}
lock_mine() {
  local p=""
  { IFS= read -r p <"$LOCK"; } 2>/dev/null || true
  [ "$p" = "$$" ]
}
# take_lock: 0 = 取った、1 = 別の更新が動いている、2 = state dir に書けない。
take_lock() {
  local mine="${LOCK}.$$" guard="${LOCK}.guard" n=0 rc=1 cur made
  lock_text >"$mine" || return 2
  while [ "$n" -lt 50 ]; do
    n=$((n + 1))
    if ln "$mine" "$LOCK" 2>/dev/null; then
      rc=0
      break
    fi
    cur="$(cat "$LOCK" 2>/dev/null)" || continue
    if lock_alive "$cur"; then break; fi
    if mkdir "$guard" 2>/dev/null; then
      if cur="$(cat "$LOCK" 2>/dev/null)" && ! lock_alive "$cur"; then rm -f "$LOCK"; fi
      rmdir "$guard"
    else
      made="$(mtime_of "$guard")"
      if [ -n "$made" ] && [ $(($(date +%s) - made)) -gt 10 ]; then rmdir "$guard" 2>/dev/null; fi
      sleep 0.1
    fi
  done
  rm -f "$mine"
  return "$rc"
}
drop_lock() { if lock_mine; then rm -f "$LOCK"; fi; }

# ---- 部品 ----

is_version() { [[ "$1" =~ ^[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}$ ]]; }
newer() {
  local IFS=.
  # shellcheck disable=SC2086
  set -- $1 $2
  if [ "$1" -ne "$4" ]; then
    [ "$1" -gt "$4" ]
  elif [ "$2" -ne "$5" ]; then
    [ "$2" -gt "$5" ]
  else
    [ "$3" -gt "$6" ]
  fi
}
wait_for() {
  local end
  end=$((SECONDS + $1))
  shift
  while :; do
    if "$@" >/dev/null 2>&1; then return 0; fi
    [ "$SECONDS" -ge "$end" ] && return 1
    beat
    sleep 1
  done
}
sha_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" 2>/dev/null | cut -d' ' -f1; else shasum -a 256 "$1" 2>/dev/null | cut -d' ' -f1; fi
}

# 監督への操作は unix socket の ctl だけ（#203 の config。TCP の管理 port は無い）。
ctl() { "$SUPERVISORD" ctl -c "$CONF" "$@"; }
# program_state: ctl status の 2 列目（Running・Stopped・Exited・Fatal など）。監督に届かなければ空。
# Go 版 supervisord 0.7.7 の実物は名前を <group>:<program>（center:center）と出し、行に色の制御文字を付ける。両方を読む。
program_state() { ctl status "$PROGRAM" 2>/dev/null | awk -v p="$PROGRAM" '{gsub(/\033\[[0-9;]*m/,"")} $1==p || $1==(p ":" p){print $2; exit}'; }
is_running() {
  local st=""
  cap st program_state
  case "$st" in Running | RUNNING) return 0 ;; esac
  return 1
}
# is_stopped: 監督が答え、program が動いていない。
is_stopped() {
  local st=""
  cap st program_state
  case "$st" in "" | Running | RUNNING | Starting | STARTING | Stopping | STOPPING) return 1 ;; esac
  return 0
}
stays_running() {
  local n=0
  while [ "$n" -lt "$SETTLE" ]; do
    is_running || return 1
    sleep 1
    n=$((n + 1))
  done
  is_running
}
# verify_up <hash>: 上限 TIMEOUT 秒の内に Running になり、SETTLE 秒 続き、置いた binary の hash が合う。駄目なら VERIFY_ERR に理由。
# center の /graphql の応答はまだ見ていない（port と token の読み方が Linux の config で未確認）。
verify_up() {
  local st="" h=""
  VERIFY_ERR=""
  if ! wait_for "$TIMEOUT" is_running; then
    cap st program_state
    VERIFY_ERR="center が ${TIMEOUT} 秒の内に Running にならない（state=${st}）"
    return 1
  fi
  if ! stays_running; then
    cap st program_state
    VERIFY_ERR="center が Running のまま ${SETTLE} 秒 続かない（state=${st}）"
    return 1
  fi
  cap h sha_of "$TARGET"
  if [ "$h" != "$1" ]; then
    VERIFY_ERR="${TARGET} の hash が期待の物でない"
    return 1
  fi
  return 0
}

# ---- 戻す ----

# start_old: 戻した binary で center を起こす。RB_ERR に理由。
# - ctl start を打つのは、監督が「止まっている」と答えたときだけ（Running なら打たない。Starting・Stopping・応答なしは待つ）。
# - Go 版 supervisord 0.7.7 は stop の直後の start を「Fail to start process」で断ることがある（実測）。
#   ctl の exit と出力は log に残すだけで、成否は実際の state（Running）で決める。
# - 断られたら上限 RB_START_MAX 回までやり直す。TIMEOUT 秒を超えたら失敗。
RB_START_MAX=5
# start_answered: start の結果が出た（Running、または Exited・Fatal）。
start_answered() {
  local st=""
  cap st program_state
  case "$st" in Running | RUNNING | Exited | EXITED | Fatal | FATAL) return 0 ;; esac
  return 1
}
start_old() {
  # 引数 new: apply で新しい binary を起こすとき。start を打った後に Exited・Fatal なら、やり直さずすぐ失敗にする（rollback へ進む）。
  local tries=0 end st out rc mode="${1:-}"
  end=$(($(date +%s) + TIMEOUT))
  while :; do
    st="$(program_state)"
    case "$st" in
      Running | RUNNING) return 0 ;;
      "" | Starting | STARTING | Stopping | STOPPING) ;;
      *)
        if [ "$mode" = new ] && [ "$tries" -gt 0 ]; then
          case "$st" in
            Exited | EXITED | Fatal | FATAL)
              RB_ERR="center が起動の後に落ちた（state=${st}、ctl start ${tries} 回）"
              return 1
              ;;
          esac
        fi
        if [ "$tries" -ge "$RB_START_MAX" ]; then
          RB_ERR="ctl start ${PROGRAM} を ${RB_START_MAX} 回 打っても Running にならない（state=${st}）"
          return 1
        fi
        tries=$((tries + 1))
        rc=0
        out="$(ctl start "$PROGRAM" 2>&1)" || rc=$?
        out="$(printf '%s\n' "$out" | awk '{gsub(/\033\[[0-9;]*m/,""); printf "%s ", $0}')"
        say "  ctl start ${tries}/${RB_START_MAX} 回目（直前の state=${st}）: exit ${rc} ${out}"
        if [ "$mode" = new ]; then
          # Running か、落ちた（Exited・Fatal）と分かるまで待つ。落ちたなら 5 秒を待ち切らない。
          wait_for 5 start_answered || true
          if is_running; then return 0; fi
        elif wait_for 5 is_running; then
          return 0
        fi
        ;;
    esac
    if [ "$(date +%s)" -ge "$end" ]; then
      RB_ERR="center を ${TIMEOUT} 秒の内に起こせない（state=$(program_state)、ctl start ${tries} 回）"
      return 1
    fi
    beat
    sleep 1
  done
}

roll_back() {
  RB_ERR=""
  ctl stop "$PROGRAM" >/dev/null 2>&1
  wait_for "$STOP_WAIT" is_stopped || say "  注意: center が止まったと確かめられない（state=$(program_state)）"
  if [ -e "$PREV" ]; then
    if ! mv -f "$PREV" "$TARGET"; then
      RB_ERR="退避した binary を ${TARGET} に戻せない"
      return 1
    fi
    say "  退避した binary を戻した: ${TARGET}"
  fi
  if [ "$(sha_of "$TARGET")" != "$OLD_SHA" ]; then
    RB_ERR="${TARGET} が前の binary でない"
    return 1
  fi
  if ! start_old; then return 1; fi
  if ! verify_up "$OLD_SHA"; then
    RB_ERR="$VERIFY_ERR"
    return 1
  fi
  return 0
}

# cleanup <理由>: 段に合わせた後始末をして、最後の state を書く。途中で止められない。
cleanup() {
  trap '' INT TERM HUP
  if [ "$STOPPED" = 0 ]; then
    rm -f "$STAGE"
    finish failed "$1"
    drop_lock
    return
  fi
  put_status rolling_back "$1"
  if roll_back; then
    rm -f "$STAGE"
    finish rolled_back "${1}。前の binary に戻した"
  else
    say "  戻せない: ${RB_ERR}"
    say "  手で戻す: ${PREV} が在れば ${TARGET} に mv し、${SUPERVISORD} ctl -c ${CONF} start ${PROGRAM}"
    finish rollback_failed "${1}。前の binary にも戻せない: ${RB_ERR}。手で戻す手順は ${LOG} に在る"
  fi
  drop_lock
}
fail() {
  DONE=1
  cleanup "$*"
  exit 1
}
on_exit() {
  local rc=$?
  # trap は cap の途中（stdout が cap の file を向いている間）でも走る。出力を log に向け直す。
  exec </dev/null >>"$LOG" 2>&1
  if [ "$DONE" = 0 ]; then
    DONE=1
    cleanup "入れ替えの途中で止められた（exit ${rc}）"
  elif [ "$FINAL" = 0 ]; then
    if [ "$STOPPED" = 0 ]; then finish failed "後始末の途中で終わった（${LOG}）"; else finish rollback_failed "戻す途中で終わった（${LOG}）"; fi
    drop_lock
  fi
  rm -f "$CAP"
}

# ---- 始め ----

if ! mkdir -p "$STATE_DIR" || ! STATE_DIR="$(cd "$STATE_DIR" && pwd -P)"; then
  echo "update-center-linux: state dir を使えない: ${STATE_DIR}" >&2
  exit 2
fi
STATUS="${STATE_DIR}/status.json"
LOG="${STATE_DIR}/log"
LOCK="${STATE_DIR}/lock"
CAP="${STATE_DIR}/.cap.$$" # cap が使う一時 file（終わる時に消す）
VERSION_FILE="${STATE_DIR}/version" # 成功した更新が書く、今の binary の版

STARTED_AT="$(now_iso)"
OLD_VERSION="$(tr -d '[:space:]' 2>/dev/null <"$VERSION_FILE")" # 2> を先に置く（初回は file が無く、shell の誤り表示を出さない）
WORKING_JSON="$(sessions_json "$WORKING")"
STATE=""
MESSAGE=""
WROTE_AT=0
STOPPED=0 # 1 = ctl stop を始めた。ここから後の失敗は戻す
DONE=0
FINAL=0
OLD_SHA=""
VERIFY_ERR=""
RB_ERR=""
if ! [[ "$BEAT" =~ ^[1-9][0-9]{0,4}$ ]]; then BEAT=60; fi

take_lock
case $? in
  0) ;;
  2)
    echo "update-center-linux: state dir に書けない: ${STATE_DIR}" >&2
    exit 2
    ;;
  *)
    say "別の更新が動いているので始めない（pid $$、${CMD}）" | tee -a "$LOG" >&2
    rm -f "$CAP"
    # unit の前後から呼ばれた時は、動いている更新（自分で戻す）に任せ、unit の起動を止めない
    case "$CMD" in recover-pre | recover-post) exit 0 ;; esac
    exit 3
    ;;
esac

# ---- recover-pre / recover-post（systemd の unit が supervisord の前後で呼ぶ二段） ----
# 固定配置のまま使う（版ごとの dir も symlink も作らない）。見るのは apply が残す .bantou-center.prev だけ。
# recover-pre: supervisord が起きる前。ctl は使えないので file だけを戻し、確かめが要る印（PENDING。中身は戻す binary の hash）を置く。
#   戻せない時は exit 1（確かめ終わっていない新しい binary で起こさない）。
# recover-post: supervisord が起きた後。印が在る時だけ、Running が続く事と hash を確かめて rolled_back / rollback_failed を書く。
#   確かめられなければ exit 1（unit は失敗になる）。印は確かめられた時（rolled_back）にだけ消す。
#   rollback_failed の間は印を残し、unit の起こし直し（Restart=）の度に確かめ直して失敗させる（起きていない center で unit を active にしない）。
PENDING="${STATE_DIR}/recover-pending"
if [ "$CMD" = recover-pre ] || [ "$CMD" = recover-post ]; then
  exec </dev/null >>"$LOG" 2>&1
  PREV_STATE="$(status_field state)"
  OLD_VERSION="$(status_field from)"
  NEW_VERSION="$(status_field to)"
  S="$(status_field startedAt)"
  if [ -n "$S" ]; then STARTED_AT="$S"; fi
  RC=0
  if [ "$CMD" = recover-pre ]; then
    if [ -e "$PREV" ]; then
      say "==== recover-pre: ${PREV} が在る（前の更新が確かめの前に止まった。state=${PREV_STATE:-無し}）"
      # 印を先に置く（印を置いた後・戻す前に死んでも、次の recover-pre が同じ事をやり直せる）
      if sha_of "$PREV" >"${PENDING}.tmp.$$" && mv -f "${PENDING}.tmp.$$" "$PENDING" && mv -f "$PREV" "$TARGET"; then
        rm -f "$STAGE"
        put_status rolling_back "更新が途中で止まっていた（${PREV_STATE:-不明}）。前の binary に戻した。起動の確かめは recover-post が行う"
      else
        rm -f "${PENDING}.tmp.$$" "$PENDING"
        finish rollback_failed "更新が途中で止まっていた（${PREV_STATE:-不明}）。${PREV} を ${TARGET} に戻せない"
        RC=1
      fi
    else
      rm -f "$STAGE"
      if [ ! -e "$PENDING" ]; then
        case "$PREV_STATE" in
          checking | staging | stopping | replacing | starting | verifying | rolling_back)
            say "==== recover-pre: 途中の state（${PREV_STATE}）が残っている。binary は入れ替わっていない"
            finish failed "更新が途中で止まっていた（${PREV_STATE}）。binary は変わっていない"
            ;;
        esac
      fi
    fi
  elif [ -e "$PENDING" ]; then
    WANT=""
    { IFS= read -r WANT <"$PENDING"; } 2>/dev/null || true
    say "==== recover-post: 戻した binary で center が起きたかを確かめる"
    # 起こし直しでの確かめ直し（前回が rollback_failed）は待ちを短くする。
    # TIMEOUT（60 秒）のまま待つと 1 回が約 65 秒になり、unit の StartLimit（300 秒に 5 回）に掛からず起こし直しが止まらない。
    if [ "$PREV_STATE" = rollback_failed ] && [[ "$TIMEOUT" =~ ^[0-9]+$ ]] && [ "$TIMEOUT" -gt "$RETRY_TIMEOUT" ]; then
      TIMEOUT="$RETRY_TIMEOUT"
    fi
    if ! [[ "$WANT" =~ ^[0-9a-f]{64}$ ]]; then
      finish rollback_failed "前の binary には戻したが、確かめに使う hash を読めない（${PENDING}）"
      RC=1
    elif verify_up "$WANT"; then
      finish rolled_back "更新が途中で止まっていた。前の binary に戻し、center が Running であることを確かめた"
      rm -f "$PENDING"
    else
      finish rollback_failed "前の binary には戻したが center の起動を確かめられない: ${VERIFY_ERR}"
      RC=1
    fi
  fi
  drop_lock
  rm -f "$CAP"
  exit "$RC"
fi

# ---- recover ----

if [ "$CMD" = recover ]; then
  exec </dev/null >>"$LOG" 2>&1
  PREV_STATE="$(status_field state)"
  OLD_VERSION="$(status_field from)"
  NEW_VERSION="$(status_field to)"
  S="$(status_field startedAt)"
  if [ -n "$S" ]; then STARTED_AT="$S"; fi
  RC=0
  if [ -e "$PREV" ]; then
    say "==== recover: ${PREV} が在る（前の更新が確かめの前に止まった。state=${PREV_STATE:-無し}）"
    if mv -f "$PREV" "$TARGET"; then
      rm -f "$STAGE"
      # 戻しただけでは center は止まったままのことがある。監督が応答するなら起こして Running を確かめる。
      # 監督が応答しないときは起動を確かめられないので、rolled_back にはせず rollback_failed にする。
      RB_ERR=""
      REC_ST="$(program_state)"
      if [ -z "$REC_ST" ]; then
        finish rollback_failed "更新が途中で止まっていた（${PREV_STATE:-不明}）。前の binary には戻したが、監督が応答しないので center の起動を確かめられない。手で戻す手順は ${LOG} に在る"
        RC=1
      elif start_old; then
        finish rolled_back "更新が途中で止まっていた（${PREV_STATE:-不明}）。前の binary に戻し、center が Running であることを確かめた"
      else
        finish rollback_failed "更新が途中で止まっていた（${PREV_STATE:-不明}）。前の binary には戻したが center を起こせない: ${RB_ERR}"
        RC=1
      fi
    else
      finish rollback_failed "更新が途中で止まっていた（${PREV_STATE:-不明}）。${PREV} を ${TARGET} に戻せない"
      RC=1
    fi
  else
    rm -f "$STAGE"
    case "$PREV_STATE" in
      checking | staging | stopping | replacing | starting | verifying | rolling_back)
        say "==== recover: 途中の state（${PREV_STATE}）が残っている。binary は入れ替わっていない"
        finish failed "更新が途中で止まっていた（${PREV_STATE}）。binary は変わっていない"
        ;;
    esac
  fi
  drop_lock
  rm -f "$CAP"
  exit "$RC"
fi

# ---- apply ----

trap on_exit EXIT
trap 'exit 130' INT TERM HUP
LOG_BYTES=""
if [ -f "$LOG" ]; then cap LOG_BYTES log_bytes; fi
if [[ "$LOG_BYTES" =~ ^[0-9]+$ ]] && [ "$LOG_BYTES" -gt 1048576 ]; then
  tail -n 1000 "$LOG" >"${LOG}.tmp" && mv -f "${LOG}.tmp" "$LOG"
fi
exec </dev/null >>"$LOG" 2>&1

say "==== center の更新: ${OLD_VERSION:-不明} → ${NEW_VERSION}（pid $$、${TARGET}）"

# 検査（center はまだ動いている。1 つでも通らなければ止めない）
put_status checking || fail "status.json を書けない"
[ -z "$ARG_ERR" ] || fail "$ARG_ERR"
is_version "$NEW_VERSION" || fail "版の形が X.Y.Z でない: ${NEW_VERSION}"
cap SHA256 lower_hex "$SHA256"
[[ "$SHA256" =~ ^[0-9a-f]{64}$ ]] || fail "sha256 が 64 桁の hex でない"
[[ "$TIMEOUT" =~ ^[1-9][0-9]{0,4}$ ]] || fail "BANTOU_UPDATE_TIMEOUT が秒の数でない: ${TIMEOUT}"
[[ "$SETTLE" =~ ^[0-9]{1,3}$ ]] || fail "BANTOU_UPDATE_SETTLE が秒の数でない: ${SETTLE}"
if [ "$TIMEOUT" -lt "$STOP_WAIT" ]; then STOP_WAIT="$TIMEOUT"; fi
[ -f "$BINARY" ] && [ ! -L "$BINARY" ] || fail "--binary が無い: ${BINARY}"
[ -x "$SUPERVISORD" ] || fail "${SUPERVISORD} が無い"
[ -r "$CONF" ] || fail "${CONF} が読めない"
[ -f "$TARGET" ] && [ ! -L "$TARGET" ] || fail "${TARGET} が無い"
[ ! -e "$PREV" ] || fail "前の更新が途中で止まっている（${PREV} が在る）。先に recover を流す"
if is_version "$OLD_VERSION"; then
  newer "$NEW_VERSION" "$OLD_VERSION" || fail "${NEW_VERSION} は今の版（${OLD_VERSION}）より新しくない"
fi
SUM=""
cap SUM sha_of "$BINARY"
[ "$SUM" = "$SHA256" ] || fail "binary の sha256 が違う（${SUM:-不明}。期待 ${SHA256}）"
cap OLD_SHA sha_of "$TARGET"
[ -n "$OLD_SHA" ] || fail "今の ${TARGET} の hash を読めない"
[ "$OLD_SHA" != "$SHA256" ] || fail "今の ${TARGET} は既に同じ binary"
[ -w "$BIN_DIR" ] || fail "${BIN_DIR} に書く権限が無い"
ST=""
if ! is_running; then
  cap ST program_state
  fail "center が Running でない（state=${ST}）"
fi
say "  検査は全部 通った（今の hash ${OLD_SHA}）"

# stage に置く（bin-dir の中。rename が同じ filesystem になる）
put_status staging || fail "status.json を書けない"
rm -f "$STAGE"
cp "$BINARY" "$STAGE" && chmod 0755 "$STAGE" || fail "stage に写せない: ${STAGE}"
STAGE_SHA=""
cap STAGE_SHA sha_of "$STAGE"
[ "$STAGE_SHA" = "$SHA256" ] || fail "stage の binary の hash が違う"
lock_mine || fail "lock を別の process に取られた"

# 止める（ここから session が止まる）
put_status stopping || fail "status.json を書けない"
T0="$SECONDS"
STOPPED=1
ctl stop "$PROGRAM" || say "  注意: ctl stop が 0 で終わらない"
if ! wait_for "$STOP_WAIT" is_stopped; then
  cap ST program_state
  fail "ctl stop の後 ${STOP_WAIT} 秒たっても center が止まらない（state=${ST}）"
fi

# 入れ替え（PREV を作ってから rename。TARGET が無い瞬間は無い）
put_status replacing
ln "$TARGET" "$PREV" || fail "今の binary を ${PREV} に退避できない"
mv -f "$STAGE" "$TARGET" || fail "新しい binary を ${TARGET} に置けない"
PLACED_SHA=""
cap PLACED_SHA sha_of "$TARGET"
[ "$PLACED_SHA" = "$SHA256" ] || fail "置いた ${TARGET} の hash が違う"

put_status starting
# stop の直後の start は断られることがある（start_old の注記）。1 回の失敗で戻さず、同じやり直しと Running の確かめを使う。
RB_ERR=""
start_old new || fail "新しい binary で center を起こせない: ${RB_ERR}"

put_status verifying
verify_up "$SHA256" || fail "$VERIFY_ERR"
DONE=1
trap '' INT TERM HUP
say "  stop から Running の確かめまで $((SECONDS - T0)) 秒"
printf '%s\n' "$NEW_VERSION" >"${VERSION_FILE}.tmp.$$" && mv -f "${VERSION_FILE}.tmp.$$" "$VERSION_FILE"
mv -f "$PREV" "$BAK" || rm -f "$PREV"
finish succeeded
drop_lock
exit 0
