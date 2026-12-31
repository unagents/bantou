#!/usr/bin/env bash
# #273 x64 受入。user の systemd で、隔離した HOME・port・registry を使う。root・container・本番の unit は使わない。
# 使い方: bash accept.sh <prepare.sh の作業 dir> upgrade|outage
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; REPO="$(cd "$HERE/../.." && pwd)"
W="${1:-}"; MODE="${2:-}"
case "$MODE" in upgrade | outage) ;; *) echo "使い方: accept.sh <作業 dir> upgrade|outage" >&2; exit 2 ;; esac
[ "$(id -u)" != 0 ] || { echo "root では流さない" >&2; exit 2; }
[ -d "$W/pkgs" ] && [ -d "$W/registry" ] || { echo "先に prepare.sh を流す" >&2; exit 2; }
T="$W/run-$MODE"; [ ! -e "$T" ] || { echo "$T が既に在る（消してから流し直す）" >&2; exit 2; }
U=fx273-center; G=fx273-registry; PORT=17910; REG=http://127.0.0.1:14873/; TOKEN=fx-token-0123456789ab
H="$T/home"; ST="$H/.local/state/bantou-center"; C="$ST/center.json"; LOG="$T/center.log"
UD="$XDG_RUNTIME_DIR/systemd/user"; NPX="$(command -v npx)"; FAILS=0
[ ! -e "$UD/$U.service" ] || { echo "$UD/$U.service が既に在る" >&2; exit 2; }
sc() { systemctl --user "$@"; }
check() { if [ "$2" = "$3" ]; then echo "PASS $1: $2"; else echo "FAIL $1: 実際=$2 期待=$3"; FAILS=$((FAILS + 1)); fi; }
cleanup() { sc stop $U $G 2>/dev/null; rm -rf "${UD:?}/$U.service" "$UD/$U.service.d"; sc daemon-reload; sc reset-failed $U $G 2>/dev/null; }
trap cleanup EXIT
ver() { curl -sS -m 10 -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{"query":"{ centerVersion { version } }"}' "http://127.0.0.1:$PORT/graphql" 2>/dev/null | sed -n 's/.*"version":"\([^"]*\)".*/\1/p'; }
wait_port() { for _ in $(seq 1 120); do curl -s -o /dev/null -m 2 "http://127.0.0.1:$PORT/graphql" && return 0; sleep 0.5; done; return 1; }
prop() { sc show $U -p "$1" --value; }
hashes() { (cd "$ST" && sha256sum center.json fx-marker); }
starts() { tail -n "+$(($1 + 1))" "$LOG" | grep -c "起動: app の版 $2"; }
lines() { wc -l <"$LOG"; }
nenv() { env HOME="$H" npm_config_registry="$REG" "$@"; }
reg_up() { sc reset-failed $G 2>/dev/null; systemd-run --user -q --unit=$G --setenv=PATH="$PATH" "$W/registry/node_modules/.bin/verdaccio" --config "$T/verdaccio.yaml"; for _ in $(seq 1 60); do curl -fsS "${REG}-/ping" >/dev/null 2>&1 && return 0; sleep 0.5; done; echo "registry が起きない" >&2; exit 1; }
pub() { local p; for p in bantou-center-linux-arm64 bantou-center-linux-x64 bantou-center; do nenv npm publish "$W/pkgs/$1/$p" --registry "$REG" --//127.0.0.1:14873/:_authToken=fx >>"$T/publish.log" 2>&1 || { echo "隔離 registry への publish に失敗: $p@$1（$T/publish.log）" >&2; exit 1; }; done; }
unit() { # latest か x.y.z。描いた unit から user の unit で使えない User= と Group= だけを外す
  bash "$REPO/packages/center/linux/center-npx.sh" render --user fx273 --home "$H" --config "$C" --npx "$NPX" --path "$(dirname "$NPX"):/usr/bin:/bin" --version "$1" >"$T/rendered-$1.service" || exit 1
  sed -e '/^User=/d' -e '/^Group=/d' "$T/rendered-$1.service" >"$UD/$U.service"; sc daemon-reload
}

mkdir -p "$ST" "$T/storage" "$UD/$U.service.d"; chmod 700 "$ST"
# brokerUrl は閉じた port。実の broker を探させず、実の center の一覧に載せない
printf '{"projects":[],"token":"%s","port":%s,"brokerUrl":"http://127.0.0.1:9"}\n' "$TOKEN" "$PORT" >"$C"; chmod 600 "$C"
date -u +%FT%TZ >"$ST/fx-marker"; printf 'registry=%s\n' "$REG" >"$H/.npmrc"
printf '[Service]\nStandardOutput=append:%s\nStandardError=append:%s\n' "$LOG" "$LOG" >"$UD/$U.service.d/log.conf"; : >"$LOG"
cat >"$T/verdaccio.yaml" <<Y
storage: $T/storage
auth: { htpasswd: { file: $T/htpasswd, max_users: -1 } }
packages:
  '**': { access: \$all, publish: \$all, unpublish: \$all }
max_body_size: 500mb
listen: 127.0.0.1:14873
log: { type: stdout, format: pretty, level: warn }
Y
echo "$(uname -m) / node $(node -v) / npm $(npm -v) / $(systemctl --version | head -1)"
reg_up; pub 0.1.130; unit latest; sc start $U; wait_port
check "旧版で起動" "$(ver)" 0.1.130; sleep 2; B="$(hashes)"; P0="$(prop MainPID)"; pub 0.1.131

if [ "$MODE" = upgrade ]; then
  check "restart 前はまだ旧版" "$(ver)" 0.1.130
  sc restart $U; check "restart の終了コード" $? 0; wait_port
  check "restart だけで新版" "$(ver)" 0.1.131
  [ "$(prop MainPID)" != "$P0" ]; check "MainPID が替わる" $? 0
  sleep 2; check "config と目印の file が同じ" "$(hashes)" "$B"
  for n in 1 2 3; do
    CG="/sys/fs/cgroup$(prop ControlGroup)"; PIDS="$(cat "$CG/cgroup.procs")"; [ -n "$PIDS" ]; check "停止 $n: 停止前の process を読めた" $? 0
    L=$(lines); sc stop $U; sleep 1
    check "停止 $n: center が SIGTERM を受けた" "$(tail -n "+$((L + 1))" "$LOG" | grep -c '終了開始: SIGTERM')" 1
    check "停止 $n: 後始末が終わった" "$(tail -n "+$((L + 1))" "$LOG" | grep -c 'bantou-center: 終了$')" 1
    LEFT=0; for p in $PIDS; do [ -e "/proc/$p" ] && { LEFT=$((LEFT + 1)); ps -o pid,ppid,stat,args -p "$p"; }; done
    check "停止 $n: 残った process" "$LEFT" 0
    check "停止 $n: cgroup の残り" "$(cat "$CG/cgroup.procs" 2>/dev/null | wc -l)" 0
    check "停止 $n: unit の結果" "$(prop Result)" success
    sc start $U; wait_port; sleep 1
  done
  unit 0.1.130; sc restart $U; wait_port; check "固定版（registry の latest は 0.1.131）" "$(ver)" 0.1.130
  sc restart $U; wait_port; check "固定版は restart しても同じ" "$(ver)" 0.1.130
else
  # 版の確定（1 つ目の ExecStartPre）の直後に registry を止める。新版は cache に無い
  printf '[Service]\nExecStartPre=%s --user stop %s\n' "$(command -v systemctl)" $G >"$UD/$U.service.d/race.conf"; sc daemon-reload
  L=$(lines); t0=$(date +%s); sc restart $U
  check "0.1.131 を確定した" "$(cat "$XDG_RUNTIME_DIR/bantou-center-npx/version" 2>/dev/null)" 0.1.131
  for _ in $(seq 1 300); do [ "$(prop ActiveState)" = failed ] && break; [ "$(starts "$L" 0.1)" = 0 ] || break; sleep 1; done
  echo "観測 $(($(date +%s) - t0)) 秒"
  check "旧版の起動" "$(starts "$L" 0.1.130)" 0; check "新版の起動" "$(starts "$L" 0.1.131)" 0
  check "最後の状態" "$(prop ActiveState)" failed
  tail -n "+$((L + 1))" "$LOG" | grep -E 'npm error code' | sort | uniq -c
  check "config と目印の file が同じ" "$(hashes)" "$B"
  rm "$UD/$U.service.d/race.conf"; sc daemon-reload; reg_up; sc reset-failed $U; sc start $U; wait_port
  check "registry の復帰後は新版" "$(ver)" 0.1.131
fi
echo "結果: FAIL $FAILS 件（記録: $T）"; [ "$FAILS" = 0 ]
