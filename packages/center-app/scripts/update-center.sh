#!/bin/bash
# 常駐の center（bantou-center.app。launchd の job が起こす）を、GitHub の release の dmg の版に入れ替える。
# Usage: update-center.sh --version X.Y.Z --url <dmg の URL> --sha256 <64 桁の hex> [--working <session 名をカンマ区切り>]
#
# center-app が、app の外に写したこの file を setsid で切り離して起動する（入れ替えの途中で center-app 自身が止まる。
# 切り離さない子は job と一緒に殺される）。設計: docs/design/center-update-button.md。macOS 標準の bash 3.2 で動く。
#
# 順（括弧は status.json の state）:
#   dmg を取る（downloading）→ 検査（checking）→ stage に ditto（staging）
#   → launchctl bootout、port が空くのを待つ（stopping。ここから session が止まる）
#   → 今の app を bak に、stage の app を app の場所に mv（replacing）→ open（starting）→ 確かめ（verifying）→ succeeded
#   止める前の失敗は failed（center は動いたまま）。止めた後の失敗は rolling_back → rolled_back、戻せなければ rollback_failed。
# 終了 code: 0 = succeeded、1 = failed・rolled_back・rollback_failed、2 = state dir を使えない、3 = 別の更新が動いている。
#
# 守る事（手作業の入れ替えで 1 度ずつ失敗した物）:
# - launchctl kickstart を使わない。app を置き換えてから kickstart -k すると Launch Constraint Violation で job が壊れる。
#   job の登録を先に外し、app を置き換え、open で app 自身に登録し直させる。
# - 入れ替えの後の最初の spawn は Launch Constraint Violation / copy_bundle_path で失敗するのが普通で、app が自分で載せ直す
#   （最悪 約 81 秒）。この行を失敗と見ない（log に写すだけ）。成功は up_once の項目が上限の内に揃う事だけで決める。
# - launchd が起こした app の ps の comm は相対 path。path の一致で探すと見落とす（procs_of は実行 file の path を lsof で見る）。
# - "$NAME" の直後に全角の文字を続けない。bash 3.2 は UTF-8 の locale で変数名の続きと読む。必ず ${NAME} と書く。
# - この file は、動いている間に書き換えられ得る（起動した新しい center-app が自分の版を写す）。bash は file を読みながら
#   進むので、全体を { } で囲み、始める前に最後まで読ませる。
# - open は環境変数を app に渡す。app が「launchd が起こした instance か」を見分ける XPC_SERVICE_NAME は、center-app から
#   受け継いでも渡さない（macOS 15 では launchd が上書きするが、それに頼らない）。
#
# sudo を使わない。token の値を log・status.json・引数に出さない。
{
set -u
umask 077
unset XPC_SERVICE_NAME
export LC_ALL=C
PATH="${PATH:+${PATH}:}/usr/bin:/bin:/usr/sbin:/sbin"
export PATH
cd /

# 既定は本番の値。試験の時だけ環境変数で変える。
LABEL="${BANTOU_UPDATE_LABEL:-jp.grrow.bantou-center}"
APP="${BANTOU_UPDATE_APP:-/Applications/bantou-center.app}"
CONFIG="${BANTOU_UPDATE_CONFIG:-${HOME}/.local/share/bantou/center-server.json}"
STATE_DIR="${BANTOU_UPDATE_STATE_DIR:-${HOME}/.local/share/bantou/center-update}"
PORT="${BANTOU_UPDATE_PORT:-}" # 空なら CONFIG の port（無ければ 7910）
TIMEOUT="${BANTOU_UPDATE_TIMEOUT:-120}"
BEAT="${BANTOU_UPDATE_BEAT:-60}" # 途中の state の間、updatedAt を新しくする間隔（秒）

AUTHORITY="bantou code signing"
BUNDLE_ID="$LABEL" # app の identifier と job の label は同じ
RELEASE_URL_RE='^https://github\.com/unagents/bantou/releases/download/[A-Za-z0-9._+-]+/[A-Za-z0-9._+-]+\.dmg$'
NEED_FREE_MB=500
KEEP_BAK=2
JOB="gui/$(id -u)/${LABEL}"

NEW_VERSION=""
URL=""
SHA256=""
WORKING=""
ARG_ERR=""
while [ $# -gt 0 ]; do
  case "$1" in
    --version | --url | --sha256 | --working)
      if [ $# -lt 2 ]; then
        ARG_ERR="引数 ${1} の値が無い"
        break
      fi
      case "$1" in
        --version) NEW_VERSION="$2" ;;
        --url) URL="$2" ;;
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

# ---- 記録（log と status.json） ----

say() { echo "$(/bin/date '+%Y-%m-%d %H:%M:%S') $*"; }
now_iso() { /bin/date -u '+%Y-%m-%dT%H:%M:%SZ'; }

# json_str <文字列>: JSON の文字列にする（改行と tab は空白、他の制御文字は消す）。
json_str() {
  printf '"'
  printf '%s' "$1" | tr '\n\r\t' '   ' | tr -d '\000-\037\177' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr -d '\n'
  printf '"'
}
# sessions_json <カンマ区切り>: 名前の JSON の配列。
sessions_json() {
  local IFS=, s out=""
  set -f
  for s in $1; do
    if [ -n "$s" ]; then out="${out:+${out},}$(json_str "$s")"; fi
  done
  set +f
  printf '[%s]' "$out"
}

# write_status: 今の STATE と MESSAGE を、status.json に一時 file からの rename で書く。
write_status() {
  local tmp="${STATUS}.tmp.$$"
  WROTE_AT="$SECONDS"
  {
    printf '{"schema":1,"state":%s,"from":%s,"to":%s,' "$(json_str "$STATE")" "$(json_str "$OLD_VERSION")" "$(json_str "$NEW_VERSION")"
    printf '"startedAt":"%s","updatedAt":"%s","pid":%s,' "$STARTED_AT" "$(now_iso)" "$$"
    printf '"message":%s,"workingSessions":%s}\n' "$(json_str "$MESSAGE")" "$WORKING_JSON"
  } >"$tmp" && /bin/mv -f "$tmp" "$STATUS"
}
# put_status <state> [message]: state を変える。
put_status() {
  STATE="$1"
  MESSAGE="${2:-}"
  say "state: ${STATE}${MESSAGE:+（${MESSAGE}）}"
  write_status
}
# beat: 途中の state の間、最後に書いてから BEAT 秒たっていれば updatedAt だけを新しくする。center と center-app は、updatedAt が
# 10 分より古い途中の state を「途中で止まった」と見る。待つ所（wait_for と slow）から呼ぶ。別の process から書かない
# （state を変える書き込みと前後して、古い state に戻さない）。
beat() {
  if [ "$FINAL" = 0 ] && [ $((SECONDS - WROTE_AT)) -ge "$BEAT" ]; then write_status; fi
}
# finish <state> [message]: 最後の state を書く。
finish() {
  FINAL=1
  put_status "$@"
}

# ---- lock（同時に 2 つ動かない） ----
# lock は 1 行目が pid、2 行目がその process の開始の時刻。pid だけだと、再起動の後に同じ番号の別の process を持ち主と見誤る。

proc_start() { TZ=UTC /bin/ps -o lstart= -p "$1" 2>/dev/null | awk '{$1=$1; print}'; }
lock_text() { printf '%s\n%s\n' "$$" "$(proc_start $$)"; }
# lock_alive <lock の中身>: 持ち主が今も動いているか。開始の時刻を読めない時は、動いていると見る。
lock_alive() {
  local pid start now
  pid="$(printf '%s\n' "$1" | sed -n 1p)"
  start="$(printf '%s\n' "$1" | sed -n 2p)"
  case "$pid" in "" | 0* | *[!0-9]*) return 1 ;; esac
  kill -0 "$pid" 2>/dev/null || return 1
  now="$(proc_start "$pid")"
  [ -z "$start" ] || [ -z "$now" ] || [ "$now" = "$start" ]
}
lock_mine() { [ "$(sed -n 1p "$LOCK" 2>/dev/null)" = "$$" ]; }
# take_lock: 0 = 取った、1 = 別の更新が動いている、2 = state dir に書けない。
take_lock() {
  local mine="${LOCK}.$$" guard="${LOCK}.guard" n=0 rc=1 cur made
  lock_text >"$mine" || return 2
  while [ "$n" -lt 50 ]; do
    n=$((n + 1))
    # link は既に在れば失敗する。中身の入った lock が一度に現れる
    if ln "$mine" "$LOCK" 2>/dev/null; then
      rc=0
      break
    fi
    cur="$(cat "$LOCK" 2>/dev/null)" || continue
    if lock_alive "$cur"; then break; fi
    # 持ち主が居ない lock を消すのは、guard を作れた 1 つだけ。中で読めた lock だけを消す（無かった時に消すと、その間に
    # 別の process が取った lock を消す）
    if mkdir "$guard" 2>/dev/null; then
      if cur="$(cat "$LOCK" 2>/dev/null)" && ! lock_alive "$cur"; then rm -f "$LOCK"; fi
      rmdir "$guard"
    else
      made="$(/usr/bin/stat -f %m "$guard" 2>/dev/null)"
      if [ -n "$made" ] && [ $(($(/bin/date +%s) - made)) -gt 10 ]; then rmdir "$guard" 2>/dev/null; fi
      /bin/sleep 0.1
    fi
  done
  rm -f "$mine"
  return "$rc"
}
drop_lock() { if lock_mine; then rm -f "$LOCK"; fi; }

# ---- 部品 ----

# plist_value <app> <key>: Info.plist の値。無ければ空（PlistBuddy は file が無い時の文を stdout に出す）。
plist_value() {
  local v
  if [ -f "$1/Contents/Info.plist" ] && v="$(/usr/libexec/PlistBuddy -c "Print $2" "$1/Contents/Info.plist" 2>/dev/null)"; then printf '%s' "$v"; fi
}
version_of() { plist_value "$1" CFBundleShortVersionString; }
is_version() { [[ "$1" =~ ^[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}$ ]]; }
# newer <A> <B>: A が B より新しい（x.y.z の数の比較）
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

# wait_for <秒> <command...>: command が成功するまで 1 秒おきに見る。上限は経過の秒で数える。
wait_for() {
  local end
  end=$(($(/bin/date +%s) + $1))
  shift
  while :; do
    if "$@" >/dev/null 2>&1; then return 0; fi
    [ "$(/bin/date +%s)" -ge "$end" ] && return 1
    beat
    sleep 1
  done
}

# slow <command...>: 長くかかり得る command を子で動かし、終わるまで beat する。終了 code は command の物。
slow() {
  local pid
  CHILD_NAME="$1"
  "$@" &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    beat
    sleep 0.2
  done
  wait "$pid"
}
# stop_child: signal で止められた時に、slow の子を残さない。hdiutil だけは終わるのを待つ（途中で止めると、後から mount され得る）。
# 子は bash の job の表から取る（signal は、子を起こしてから pid を変数に入れるまでの間にも来る）。
stop_child() {
  local p
  for p in $(jobs -pr); do
    if [ "$CHILD_NAME" != hdiutil ]; then kill -TERM "$p" 2>/dev/null; fi
    wait "$p" 2>/dev/null
  done
}

# sig_ok <app>: --deep --strict が通り、Authority と Identifier が期待どおり。駄目なら SIG_ERR に理由。
sig_ok() {
  local info
  SIG_ERR=""
  if ! slow codesign --verify --deep --strict "$1" >/dev/null 2>&1; then
    SIG_ERR="codesign --verify --deep --strict が通らない"
    return 1
  fi
  info="$(codesign -dv --verbose=4 "$1" 2>&1)"
  if ! printf '%s\n' "$info" | grep -qx "Authority=${AUTHORITY}"; then
    SIG_ERR="Authority が「${AUTHORITY}」でない"
    return 1
  fi
  if ! printf '%s\n' "$info" | grep -qxF "Identifier=${BUNDLE_ID}"; then
    SIG_ERR="Identifier が ${BUNDLE_ID} でない"
    return 1
  fi
  return 0
}

# job_field <key>: launchctl print の「<key> = <値>」の最初の行の値（下の節にも state の行が在る。job 自身の行が最初）。
job_field() {
  launchctl print "$JOB" 2>/dev/null |
    awk -v k="$1 = " '{l=$0; sub(/^[ \t]+/,"",l); if (index(l,k)==1) {print substr(l,length(k)+1); exit}}'
}
job_loaded() { launchctl print "$JOB" >/dev/null 2>&1; }
job_unloaded() { ! job_loaded; }

listener_pid() { lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null | head -1; }
port_free() { [ -z "$(listener_pid)" ]; }
ppid_of() { if [ -n "$1" ]; then ps -o ppid= -p "$1" 2>/dev/null | tr -d ' '; fi; }

# exe_of <pid>: 動いている実行 file の絶対 path。分からなければ空。
exe_of() { if [ -n "$1" ]; then lsof -nP -a -p "$1" -d txt -Fn 2>/dev/null | sed -n 's/^n//p' | head -1; fi; }
# running_from <pid> <file>: その process の実行 file が、今 <file> に在る物と同じ inode か。
running_from() {
  local want
  [ -n "$1" ] || return 1
  want="$(/usr/bin/stat -f %i "$2" 2>/dev/null)"
  [ -n "$want" ] || return 1
  lsof -nP -a -p "$1" -d txt -Fi 2>/dev/null | grep -qx "i${want}"
}
# procs_of <file>: <file> を実行している process の pid。名前で候補を出し、実行 file の path で絞る（別の場所に置いた
# bantou-center.app の process を数えない）。path を読めない自分の process は、終わったと言えないので数える。
procs_of() {
  local p x
  for p in $(ps -axo pid=,comm= | awk -v n="${1##*/}" '{p=$1; $1=""; sub(/^ /,""); l=length($0); k=length(n); if ($0==n || (l>k && substr($0,l-k)==("/" n))) print p}'); do
    x="$(exe_of "$p")"
    if [ "$x" = "$1" ] || { [ -z "$x" ] && kill -0 "$p" 2>/dev/null; }; then echo "$p"; fi
  done
}
procs_gone() { [ -z "$(procs_of "$1")" ]; }
# term_procs <file>: <file> を実行していると確かめた process だけに SIGTERM を送る。
term_procs() {
  local p
  for p in $(procs_of "$1"); do
    if [ "$(exe_of "$p")" = "$1" ]; then kill -TERM "$p" 2>/dev/null; fi
  done
}

# 今の job と listener を読む（LD_STATE・LD_PID・L_PID・L_PPID）。
read_job() {
  LD_STATE="$(job_field state)"
  LD_PID="$(job_field pid)"
  L_PID="$(listener_pid)"
  L_PPID="$(ppid_of "$L_PID")"
}
seen() { echo "job state=${LD_STATE:-none} pid=${LD_PID:-none} / port ${PORT} listener pid=${L_PID:-none} ppid=${L_PPID:-none}"; }

# curl は ~/.curlrc（-q）と proxy の環境変数（--noproxy）を使わない。token を 127.0.0.1 の外に出さない。
# center の応答: 認証なしの /graphql に 401 + www-authenticate: Bearer
answers_as_center() {
  curl -q -s --noproxy '*' -m 5 -o /dev/null -D - -X POST -H 'content-type: application/json' \
    --data '{"query":"{ __typename }"}' "http://127.0.0.1:${PORT}/graphql" 2>/dev/null |
    tr -d '\r' | awk 'NR==1 && $2!="401"{bad=1} tolower($1)=="www-authenticate:" && $2 ~ /^Bearer/{ok=1} END{exit (ok && !bad)?0:1}'
}
# 認証の header の行。token は config の物。無い構成（client が鍵だけでつながる形）は center が作る internal-token。
auth_header() {
  local t
  t="$(/usr/bin/plutil -extract token raw -expect string -o - "$CONFIG" 2>/dev/null)" || t=""
  if [ -z "$t" ]; then t="$(cat "$INTERNAL_TOKEN" 2>/dev/null | tr -d '[:space:]')"; fi
  [ "${#t}" -ge 12 ] || return 1
  printf 'Authorization: Bearer %s\n' "$t"
}
# token で /graphql が 200 か。token は curl の stdin に渡す（引数に出ない）。
token_accepted() {
  local code
  code="$(auth_header | curl -q -s --noproxy '*' -m 10 -o /dev/null -w '%{http_code}' -X POST -H @- -H 'content-type: application/json' \
    --data '{"query":"{ __typename }"}' "http://127.0.0.1:${PORT}/graphql" 2>/dev/null)"
  [ "$code" = "200" ]
}

# center-app.log の、印（mark_app_log）から後の行。
mark_app_log() {
  APP_LOG_LINES=0
  if [ -f "$APP_LOG" ]; then APP_LOG_LINES="$(wc -l <"$APP_LOG" | tr -d ' ')"; fi
}
app_log_new() { tail -n +"$((APP_LOG_LINES + 1))" "$APP_LOG" 2>/dev/null; }
# launchd の job に任せた印の行。
handoff_line() { app_log_new | grep -E '^\[[0-9]+\] (launchd に載せ直した[[:space:]]*$|launchd の instance が動いている)' | tail -1; }
app_log_say() {
  local m
  app_log_new | grep -e 'launchd' -e '起こさずに終わる' -e '自分で center を起こす' -e 'center を起動した: pid=' \
    -e 'center を止める' -e 'center が終わった' -e 'signal ' -e '^\[[0-9]*\] start' |
    tail -12 | while IFS= read -r m; do say "  center-app.log: ${m}"; done
}
messenger_last() { app_log_new | grep -e 'messenger 接続: name=' -e 'messenger に繋げない' | tail -1; }
messenger_connected() {
  case "$(messenger_last)" in *"messenger 接続: name="*) return 0 ;; esac
  return 1
}

# system_log_say <時刻(epoch)>: その時刻から後の Launch Constraint Violation / copy_bundle_path の行を写す。判定に使わない。
system_log_say() {
  local m
  log show --start "$(/bin/date -r "$1" '+%Y-%m-%d %H:%M:%S')" --style compact \
    --predicate 'eventMessage CONTAINS "Launch Constraint Violation" OR eventMessage CONTAINS "copy_bundle_path"' 2>/dev/null |
    grep -v 'log run noninteractively' | grep -F 'bantou-center' | tail -6 |
    while IFS= read -r m; do say "  system の log（記録だけ）: ${m}"; done
}

# ---- 作業の置き場 ----

mounted() { mount | grep -qF " on ${MNT} ("; }
detach_dmg() {
  if ! mounted; then return 0; fi
  hdiutil detach "$MNT" >/dev/null 2>&1 || hdiutil detach -force "$MNT" >/dev/null 2>&1
  ! mounted
}
drop_dl() {
  rm -f "$DMG"
  if detach_dmg; then
    rm -rf "$DL"
  else
    say "  注意: dmg を外せない: ${MNT}"
  fi
}
# bak の古い世代を消す（名前は時刻。新しい KEEP_BAK 個を残す）。
prune_bak() {
  local d
  # 途中で死んだ更新が作った空の世代は数えない
  rmdir "$BAK_DIR"/* 2>/dev/null
  for d in $(ls "$BAK_DIR" 2>/dev/null | grep -E '^[0-9]{8}-[0-9]{6}$' | sort -r | tail -n +"$((KEEP_BAK + 1))"); do
    say "  古い退避を消す: ${BAK_DIR}/${d}"
    rm -rf "${BAK_DIR:?}/${d}"
  done
}

# ---- 止める ----

# stop_job [force]: job の登録を外し、app と center が終わり、port が空くのを待つ。force（戻す時）は残った process に
# SIGTERM を送る。駄目なら STOP_ERR に理由。
stop_job() {
  local force="${1:-}" out rc f
  STOP_ERR=""
  if job_loaded; then
    say "  launchctl bootout ${JOB}"
    out="$(launchctl bootout "$JOB" 2>&1)"
    rc=$?
    if [ -n "$out" ]; then say "  launchctl: ${out}"; fi
    if ! wait_for "$STOP_WAIT" job_unloaded; then
      STOP_ERR="bootout（exit ${rc}）の後 ${STOP_WAIT} 秒たっても launchd に job が在る"
      return 1
    fi
  else
    say "  launchd に ${JOB} は無い（bootout は要らない）"
  fi
  for f in "$APP_EXE" "$CENTER_EXE"; do
    if wait_for "$STOP_WAIT" procs_gone "$f"; then continue; fi
    if [ "$force" != force ]; then
      STOP_ERR="bootout の後 ${STOP_WAIT} 秒たっても ${f##*/} が終わらない"
      return 1
    fi
    say "  ${f##*/} が残っている: SIGTERM"
    term_procs "$f"
    wait_for "$STOP_WAIT" procs_gone "$f" || say "  注意: ${f##*/} が終わらない"
  done
  if ! wait_for "$STOP_WAIT" port_free; then
    STOP_ERR="port ${PORT} が ${STOP_WAIT} 秒で空かない（$(exe_of "$(listener_pid)")）"
    return 1
  fi
  return 0
}

# ---- 確かめ ----

# up_once <版>: 使える状態かを 1 回 見る。駄目なら VERIFY_ERR に、欠けている物。
up_once() {
  local v
  VERIFY_ERR=""
  read_job
  if [ "$LD_STATE" != "running" ] || [ -z "$LD_PID" ]; then
    VERIFY_ERR="job が running でない"
    return 1
  fi
  if [ -z "$L_PID" ]; then
    VERIFY_ERR="port ${PORT} に listener が居ない"
    return 1
  fi
  if [ "$L_PPID" != "$LD_PID" ]; then
    VERIFY_ERR="port ${PORT} の listener が job の子でない"
    return 1
  fi
  if [ "$(exe_of "$L_PID")" != "$CENTER_EXE" ] || ! running_from "$L_PID" "$CENTER_EXE" || ! running_from "$LD_PID" "$APP_EXE"; then
    VERIFY_ERR="動いている center か app が ${APP} の物でない"
    return 1
  fi
  v="$(version_of "$APP")"
  if [ "$v" != "$1" ]; then
    VERIFY_ERR="${APP} の版が ${v:-不明}（${1} のはず）"
    return 1
  fi
  if [ -z "$(handoff_line)" ]; then
    VERIFY_ERR="center-app.log に、launchd の job に任せた行が無い"
    return 1
  fi
  if ! answers_as_center; then
    VERIFY_ERR="認証なしの /graphql が 401 + Bearer でない"
    return 1
  fi
  if ! token_accepted; then
    VERIFY_ERR="token で /graphql が 200 にならない"
    return 1
  fi
  return 0
}
# verify_up <版>: 上限 TIMEOUT 秒の内に up_once が通るか。
verify_up() {
  if ! wait_for "$TIMEOUT" up_once "$1"; then
    VERIFY_ERR="${1} の center が ${TIMEOUT} 秒の内に使えるようにならない（${VERIFY_ERR}）"
    say "  ${VERIFY_ERR}"
    say "  $(seen)、job state=$(job_field 'job state')、last exit code=$(job_field 'last exit code')"
    app_log_say
    return 1
  fi
  say "  $(seen)（listener は job の子、実行 file は ${APP} の物、版 ${1}）"
  say "  認証なしの /graphql は 401 + Bearer、token で 200"
  app_log_say
  return 0
}

# ---- 戻す ----

# 止めた後の失敗: 新しい app を退け、bak の app を戻し、open して、同じ確かめをする。駄目なら RB_ERR に理由。
roll_back() {
  local dest v
  RB_ERR=""
  # bootout が効かなかった時: まだ前の center が動いている。何も変えない
  if [ "$(version_of "$APP")" = "$OLD_VERSION" ]; then
    read_job
    if [ "$LD_STATE" = "running" ] && [ -n "$LD_PID" ] && [ "$L_PPID" = "$LD_PID" ] &&
      running_from "$L_PID" "$CENTER_EXE" && answers_as_center; then
      say "  前の center（${OLD_VERSION}）が動き続けている。何も変えない（$(seen)）"
      return 0
    fi
  fi
  mark_app_log
  stop_job force || say "  注意: ${STOP_ERR}"
  if [ -e "$APP" ] && [ "$(version_of "$APP")" != "$OLD_VERSION" ]; then
    mkdir -p "$STAGE"
    dest="${STAGE}/bantou-center.app"
    if [ -e "$dest" ]; then dest="${STAGE}/failed-${TS}.app"; fi
    if ! mv "$APP" "$dest"; then
      RB_ERR="${APP} を退けられない"
      return 1
    fi
    say "  新しい app を退けた: ${dest}"
  fi
  if [ ! -e "$APP" ]; then
    if ! mv "${BAK}/bantou-center.app" "$APP"; then
      RB_ERR="退避した app を ${APP} に戻せない"
      return 1
    fi
    say "  退避した app を戻した: ${APP}"
  fi
  v="$(version_of "$APP")"
  if [ "$v" != "$OLD_VERSION" ]; then
    RB_ERR="${APP} の版が ${v:-不明}（${OLD_VERSION} のはず）"
    return 1
  fi
  if ! sig_ok "$APP"; then
    RB_ERR="戻した app の署名: ${SIG_ERR}"
    return 1
  fi
  if ! port_free; then
    RB_ERR="port ${PORT} が空いていない（$(exe_of "$(listener_pid)")）"
    return 1
  fi
  say "  open ${APP}"
  if ! open "$APP"; then
    RB_ERR="${APP} を open できない"
    return 1
  fi
  if ! verify_up "$OLD_VERSION"; then
    RB_ERR="$VERIFY_ERR"
    return 1
  fi
  return 0
}

manual_hint() {
  say "  手で戻す（Terminal で）:"
  say "    1. launchctl bootout ${JOB}（job が無ければ error になる。そのまま進む）"
  say "    2. ${BAK}/bantou-center.app が在れば: 今の ${APP} を別の場所に mv し、退避の app を ${APP} に mv する"
  say "    3. open ${APP}（launchctl kickstart は使わない）"
}

# ---- 終わり方 ----

# recover <理由>: 段に合わせた後始末をして、最後の state を書く。途中で止められない。
recover() {
  trap '' INT TERM HUP
  exec >>"$LOG" 2>&1 # signal は wait_for の中（出力は /dev/null）でも来る
  stop_child
  if [ "$STOPPED" = 0 ]; then
    drop_dl
    rm -rf "$STAGE"
    rmdir "$BAK" 2>/dev/null
    finish failed "$1"
    drop_lock
    return
  fi
  put_status rolling_back "$1"
  if roll_back; then
    drop_dl
    rmdir "$BAK" 2>/dev/null
    finish rolled_back "${1}。前の版（${OLD_VERSION}）に戻した"
  else
    say "  戻せない: ${RB_ERR}"
    manual_hint
    drop_dl
    finish rollback_failed "${1}。前の版（${OLD_VERSION}）にも戻せない: ${RB_ERR}。手で戻す手順は ${LOG} に在る"
  fi
  drop_lock
  system_log_say "$T0"
}
fail() {
  DONE=1
  recover "$*"
  exit 1
}
# fail も成功も通らずに終わった時（signal、bash の error）も、fail と同じ後始末をする。
on_exit() {
  local rc=$?
  if [ "$DONE" = 0 ]; then
    DONE=1
    recover "入れ替えの途中で止められた（exit ${rc}）"
  elif [ "$FINAL" = 0 ]; then
    # 後始末の途中の bash の error
    if [ "$STOPPED" = 0 ]; then finish failed "後始末の途中で終わった（${LOG}）"; else finish rollback_failed "戻す途中で終わった（${LOG}）"; fi
    drop_lock
  fi
}

# ---- 始め ----

if ! mkdir -p "$STATE_DIR" || ! STATE_DIR="$(cd "$STATE_DIR" && pwd -P)"; then
  echo "update-center: state dir を使えない: ${STATE_DIR}" >&2
  exit 2
fi
STATUS="${STATE_DIR}/status.json"
LOG="${STATE_DIR}/log"
LOCK="${STATE_DIR}/lock"
DL="${STATE_DIR}/dl"
DMG="${DL}/bantou.dmg"
MNT="${DL}/mnt"
STAGE="${STATE_DIR}/stage"
BAK_DIR="${STATE_DIR}/bak"
TS="$(/bin/date -u '+%Y%m%d-%H%M%S')"
BAK="${BAK_DIR}/${TS}"
# app の場所は symlink を解いた path にする（lsof が出す実行 file の path と比べる）
if APP_PARENT="$(cd "$(dirname "$APP")" 2>/dev/null && pwd -P)"; then APP="${APP_PARENT%/}/$(basename "$APP")"; else APP_PARENT="$(dirname "$APP")"; fi
APP_EXE="${APP}/Contents/MacOS/bantou-center-app"
CENTER_EXE="${APP}/Contents/MacOS/bantou-center"
DESKTOP_CENTER_EXE="${APP_PARENT%/}/bantou.app/Contents/MacOS/bantou-center"
# center-app と center が、config と同じ dir に置く物
APP_LOG="$(dirname "$CONFIG")/center-app.log"
INTERNAL_TOKEN="$(dirname "$CONFIG")/internal-token"

STARTED_AT="$(now_iso)"
OLD_VERSION="$(version_of "$APP")"
WORKING_JSON="$(sessions_json "$WORKING")"
STATE=""
MESSAGE=""
WROTE_AT=0
CHILD_NAME="" # slow の子の command
STOPPED=0 # 1 = bootout を始めた。ここから後の失敗は戻す
DONE=0
FINAL=0
T0=0
APP_LOG_LINES=0
LD_STATE=""
LD_PID=""
L_PID=""
L_PPID=""
SIG_ERR=""
STOP_ERR=""
VERIFY_ERR=""
RB_ERR=""

take_lock
case $? in
  0) ;;
  2)
    echo "update-center: state dir に書けない: ${STATE_DIR}" >&2
    exit 2
    ;;
  *)
    say "別の更新が動いているので始めない（pid $$、${NEW_VERSION}）" | tee -a "$LOG" >&2
    exit 3
    ;;
esac
trap on_exit EXIT
trap 'exit 130' INT TERM HUP
if [ -f "$LOG" ] && [ "$(/usr/bin/stat -f %z "$LOG")" -gt 1048576 ]; then
  tail -n 1000 "$LOG" >"${LOG}.tmp" && /bin/mv -f "${LOG}.tmp" "$LOG"
fi
exec </dev/null >>"$LOG" 2>&1

say "==== center の更新: ${OLD_VERSION:-不明} → ${NEW_VERSION}（pid $$、job ${JOB}、app ${APP}）"

# ---- 取得 ----

if ! [[ "$BEAT" =~ ^[1-9][0-9]{0,4}$ ]]; then BEAT=60; fi
put_status downloading || fail "status.json を書けない"
[ -z "$ARG_ERR" ] || fail "$ARG_ERR"
is_version "$NEW_VERSION" || fail "版の形が X.Y.Z でない: ${NEW_VERSION}"
SHA256="$(printf '%s' "$SHA256" | tr 'A-F' 'a-f')"
[[ "$SHA256" =~ ^[0-9a-f]{64}$ ]] || fail "sha256 が 64 桁の hex でない"
[[ "$URL" =~ $RELEASE_URL_RE ]] || fail "dmg の URL が bantou の GitHub の release の物でない: ${URL}"
case "$URL" in *..*) fail "dmg の URL が bantou の GitHub の release の物でない: ${URL}" ;; esac
[[ "$TIMEOUT" =~ ^[1-9][0-9]{0,4}$ ]] || fail "BANTOU_UPDATE_TIMEOUT が秒の数でない: ${TIMEOUT}"
STOP_WAIT=30
if [ "$TIMEOUT" -lt "$STOP_WAIT" ]; then STOP_WAIT="$TIMEOUT"; fi
for t in launchctl codesign hdiutil ditto xattr lsof ps curl open mount df log /usr/bin/plutil /usr/bin/shasum /usr/libexec/PlistBuddy; do
  command -v "$t" >/dev/null 2>&1 || fail "${t} が無い"
done

if [ ! -d "$APP" ] || [ -L "$APP" ]; then fail "${APP} が無い（前の更新が途中で止まった時は、前の app が ${BAK_DIR} に在る）"; fi
is_version "$OLD_VERSION" || fail "今の ${APP} の版が読めない: ${OLD_VERSION}"
newer "$NEW_VERSION" "$OLD_VERSION" || fail "${NEW_VERSION} は今の版（${OLD_VERSION}）より新しくない"

check_free() {
  local mb
  mb="$(df -m "$STATE_DIR" | awk 'NR==2{print $4}')"
  [ -n "$mb" ] && [ "$mb" -ge "$NEED_FREE_MB" ] || fail "空きが足りない（${mb:-不明}MB。${NEED_FREE_MB}MB 以上要る）"
}
check_free
# 途中で死んだ前の更新の残り
detach_dmg || fail "前の更新の dmg を外せない: ${MNT}"
rm -rf "$DL"
mkdir -p "$MNT" || fail "dmg の置き場を作れない: ${DL}"
say "  取る: ${URL}"
slow curl -q -fsSL --proto '=https' --proto-redir '=https' --max-redirs 5 --connect-timeout 30 --speed-limit 1024 --speed-time 60 \
  --max-time 1800 --retry 2 -o "$DMG" "$URL" || fail "dmg を取れない（curl の exit $?）"

# ---- 検査（center はまだ動いている。1 つでも通らなければ止めない） ----

put_status checking || fail "status.json を書けない"
slow /usr/bin/shasum -a 256 "$DMG" >"${DL}/sum"
SUM="$(awk '{print $1}' "${DL}/sum")"
[ "$SUM" = "$SHA256" ] || fail "dmg の sha256 が違う（${SUM:-不明}。期待 ${SHA256}）"
slow hdiutil attach "$DMG" -readonly -nobrowse -noautoopen -mountpoint "$MNT" >/dev/null 2>&1 || fail "dmg を mount できない"
mount | grep -F " on ${MNT} (" | grep -q 'read-only' || fail "dmg が読み取り専用で mount されていない"
SRC="${MNT}/bantou-center.app"
[ -d "$SRC" ] || fail "dmg に bantou-center.app が無い"
V="$(version_of "$SRC")"
[ "$V" = "$NEW_VERSION" ] || fail "dmg の bantou-center.app の版が ${V:-不明}（${NEW_VERSION} のはず）"
[ "$(plist_value "$SRC" CFBundleIdentifier)" = "$BUNDLE_ID" ] ||
  fail "dmg の bantou-center.app の CFBundleIdentifier が ${BUNDLE_ID} でない"
sig_ok "$SRC" || fail "dmg の bantou-center.app の署名: ${SIG_ERR}"
for f in Contents/MacOS/bantou-center-app Contents/MacOS/bantou-center Contents/MacOS/bantou-pty-wrapper "Contents/Library/LaunchAgents/${LABEL}.plist"; do
  [ -e "$SRC/$f" ] || fail "dmg の bantou-center.app に ${f} が無い"
done
say "  dmg: sha256 が一致。bantou-center.app は版 ${V}、署名 OK、中身が揃っている"

# 今の app は戻す先になるので、署名も確かめる
sig_ok "$APP" || fail "今の ${APP} の署名: ${SIG_ERR}（戻す先に使えない）"

[ -r "$CONFIG" ] || fail "${CONFIG} が読めない"
if [ -z "$PORT" ]; then PORT="$(/usr/bin/plutil -extract port raw -expect integer -o - "$CONFIG" 2>/dev/null)" || PORT=7910; fi
auth_header >/dev/null || fail "center の token が無い（入れ替えの後に /graphql を確かめられない）"
job_loaded || fail "launchd に ${JOB} が無い"
read_job
say "  $(seen)"
[ "$LD_STATE" = "running" ] && [ -n "$LD_PID" ] || fail "job が running でない（$(seen)）"
[ -n "$L_PID" ] || fail "port ${PORT} に listener が居ない"
[ "$L_PPID" = "$LD_PID" ] || fail "port ${PORT} の listener が job の子でない（$(seen)）"
[ "$(exe_of "$L_PID")" = "$CENTER_EXE" ] && running_from "$L_PID" "$CENTER_EXE" && running_from "$LD_PID" "$APP_EXE" ||
  fail "動いている center か app が、今の ${APP} の物でない"
answers_as_center || fail "port ${PORT} が center として応答しない（401 + Bearer でない）"
token_accepted || fail "center の token で /graphql が通らない"
procs_gone "$DESKTOP_CENTER_EXE" || fail "desktop の center が動いている（port を取り合う）"

# stage・bak と app は同じ volume（mv を rename にする）
[ "$(/usr/bin/stat -f %d "$STATE_DIR")" = "$(/usr/bin/stat -f %d "$APP_PARENT")" ] || fail "${STATE_DIR} と ${APP_PARENT} が別の volume"
[ -w "$APP_PARENT" ] && [ -w "$APP" ] || fail "${APP} を置き換える権限が無い"
check_free
say "  検査は全部 通った"

# ---- stage に置く ----

put_status staging || fail "status.json を書けない"
rm -rf "$STAGE"
mkdir "$STAGE" || fail "stage を作れない: ${STAGE}"
mkdir -p "$BAK_DIR" && mkdir "$BAK" || fail "退避の置き場を作れない: ${BAK}"
slow ditto "$SRC" "$STAGE/bantou-center.app" || fail "dmg から copy できない"
xattr -dr com.apple.quarantine "$STAGE/bantou-center.app" 2>/dev/null
xattr -r "$STAGE/bantou-center.app" 2>/dev/null | grep -q 'com.apple.quarantine' && fail "quarantine を外せない"
V="$(version_of "$STAGE/bantou-center.app")"
[ "$V" = "$NEW_VERSION" ] || fail "stage の app の版が ${V:-不明}（${NEW_VERSION} のはず）"
sig_ok "$STAGE/bantou-center.app" || fail "stage の app の署名: ${SIG_ERR}"
drop_dl
lock_mine || fail "lock を別の process に取られた"

# ---- 止める（ここから session が止まる） ----

put_status stopping || fail "status.json を書けない"
mark_app_log
T0="$(/bin/date +%s)"
STOPPED=1
stop_job || fail "$STOP_ERR"
procs_gone "$DESKTOP_CENTER_EXE" || fail "desktop が自分の center を起こした"
say "  止まった（$(($(/bin/date +%s) - T0)) 秒）"

# ---- 入れ替え ----

put_status replacing
mv "$APP" "$BAK/bantou-center.app" || fail "今の app を ${BAK} に退避できない"
mv "$STAGE/bantou-center.app" "$APP" || fail "新しい app を ${APP} に置けない"
V="$(version_of "$APP")"
[ "$V" = "$NEW_VERSION" ] || fail "${APP} の版が ${V:-不明}（${NEW_VERSION} のはず）"
sig_ok "$APP" || fail "入れ替えた ${APP} の署名: ${SIG_ERR}"
port_free || fail "port ${PORT} を別の process が取った（$(exe_of "$(listener_pid)")）"

# ---- 起こす（job が無いので、app が自分で launchd に登録し直す） ----

put_status starting
open "$APP" || fail "${APP} を open できない"

# ---- 確かめ ----

put_status verifying
verify_up "$NEW_VERSION" || fail "$VERIFY_ERR"
DONE=1
trap '' INT TERM HUP
say "  bootout から新しい center の応答まで $(($(/bin/date +%s) - T0)) 秒"
drop_dl
rm -rf "$STAGE"
prune_bak
finish succeeded

# 成功の後の記録。center の messenger がつながらなくても戻さない（center は 30 秒おきにつなぎ直す）。
MESSENGER_WAIT=40
if [ "$TIMEOUT" -lt "$MESSENGER_WAIT" ]; then MESSENGER_WAIT="$TIMEOUT"; fi
if wait_for "$MESSENGER_WAIT" messenger_connected; then
  say "  messenger につながった"
elif [ -n "$(messenger_last)" ]; then
  say "  注意: messenger につながらない: $(messenger_last)"
  put_status succeeded "messenger につながっていない。システム設定のプライバシーとセキュリティ > ローカルネットワークで bantou-center を OFF → ON にして、center を起動し直す"
else
  say "  center-app.log に messenger の行が無い"
fi
drop_lock
system_log_say "$T0"
exit 0
}
