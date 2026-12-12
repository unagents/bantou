#!/usr/bin/env bash
# bantou-web の設置 kit（docs/ops/web-install.md の 0.1・3〜8 章を 1 本にした物）。冪等。
# 使い方は同じ dir の README.md。実値（host 名・IP・email・token・Cloudflare の識別子）はこの file に書かない。全部引数で受ける。
#
# root で流す（既定）: run-user の作成・linger・nginx の server block と鍵の file を作り、
#   run-user として npm install・config・systemd の user unit・起動・確かめをする。
# --user-only: root の段を全部飛ばし、今の user で run-user の段（install・config・手で起動して確かめ・止める）だけを流す（試し用）。
set -euo pipefail
umask 077

WEB_VERSION="0.1.93"
RUN_USER="bantou-web"
PORT="8787"
TEAM="" AUD="" HOSTNAME_PUB="" CENTER_URL="" RELAY_SRC="127.0.0.1"
EMAILS=()
TOKEN_MODE="center-key"   # center-key: center の POST /auth/key で 202 の上で鍵を取る。stdin: 標準入力から 1 行読む
USER_ONLY=0
BASE=""                   # --user-only の時の置き場（既定 ./bantou-web-try）
NGINX_CONF_DIR="/etc/nginx"

die() { echo "setup: 止めた: $*" >&2; exit 1; }
say() { echo "setup: $*"; }

usage() {
  cat <<'U'
setup-root.sh --team <team> --aud <aud-tag> --email <email> [--email <email>...]
              --center-url <http://<center-host>:<port>> --hostname <公開の hostname>
              [--run-user bantou-web] [--port 8787] [--relay-source 127.0.0.1]
              [--token-stdin] [--user-only [--base <dir>]]
U
}

while [ $# -gt 0 ]; do
  case "$1" in
    --team) TEAM="${2:-}"; shift 2 ;;
    --aud) AUD="${2:-}"; shift 2 ;;
    --email) EMAILS+=("${2:-}"); shift 2 ;;
    --center-url) CENTER_URL="${2:-}"; shift 2 ;;
    --hostname) HOSTNAME_PUB="${2:-}"; shift 2 ;;
    --run-user) RUN_USER="${2:-}"; shift 2 ;;
    --port) PORT="${2:-}"; shift 2 ;;
    --relay-source) RELAY_SRC="${2:-}"; shift 2 ;;
    --token-stdin) TOKEN_MODE="stdin"; shift ;;
    --user-only) USER_ONLY=1; shift ;;
    --base) BASE="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "知らない引数: $1" ;;
  esac
done

# ---- 引数の検査 ----
[[ "$TEAM" =~ ^[A-Za-z0-9-]+$ ]] || die "--team は英数字と - だけ"
[[ "$AUD" =~ ^[A-Za-z0-9]+$ ]] || die "--aud は Access application の AUD tag（英数字）"
[ "${#EMAILS[@]}" -gt 0 ] || die "--email を 1 つ以上"
for e in "${EMAILS[@]}"; do [[ "$e" =~ ^[^@[:space:]\"]+@[^@[:space:]\"]+$ ]] || die "--email の形が誤り"; done
[[ "$CENTER_URL" =~ ^https?://[^/@[:space:]]+(/.*)?$ ]] || die "--center-url は http(s)://<host>:<port>（userinfo なし）"
[[ "$PORT" =~ ^[0-9]+$ ]] && [ "$PORT" -ge 1 ] && [ "$PORT" -le 65535 ] || die "--port は 1〜65535"
[[ "$RUN_USER" =~ ^[a-z_][a-z0-9_-]*$ ]] || die "--run-user の形が誤り"
if [ "$USER_ONLY" -eq 0 ]; then
  [[ "$HOSTNAME_PUB" =~ ^[A-Za-z0-9.-]+$ ]] || die "--hostname は公開の hostname"
  [[ "$RELAY_SRC" =~ ^[0-9A-Fa-f.:/]+$ ]] || die "--relay-source は IP か CIDR"
fi
CENTER_BASE="${CENTER_URL%/}"; CENTER_BASE="${CENTER_BASE%/mcp}"
CENTER_MCP="$CENTER_BASE/mcp"

# ---- node 22 以上 ----
command -v node >/dev/null || die "node が無い。node 22 以上を system に入れてから流し直す（このscriptは入れない）"
command -v npm >/dev/null || die "npm が無い。node 22 以上と npm を入れてから流し直す"
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 22 ] || die "node が $NODE_MAJOR 系。22 以上が要る（package の engines）"
NODE_BIN="$(command -v node)"
command -v curl >/dev/null || die "curl が無い"

# ---- 置き場 ----
if [ "$USER_ONLY" -eq 1 ]; then
  [ "$(id -u)" -ne 0 ] || die "--user-only は root で流さない"
  BASE="$(realpath -m "${BASE:-./bantou-web-try}")"
  HOME_DIR="$BASE"
  as_run() { "$@"; }
else
  [ "$(id -u)" -eq 0 ] || die "root で流す（試しは --user-only）"
  command -v nginx >/dev/null || die "nginx が無い。入れてから流し直す（このscriptは入れない）"
  command -v systemctl >/dev/null && command -v loginctl >/dev/null || die "systemd が要る"
  # 1) run-user（人の login 用でない。HOME 750）
  if ! id "$RUN_USER" >/dev/null 2>&1; then
    useradd --system --create-home --shell /usr/sbin/nologin "$RUN_USER"
    say "run-user を作った"
  fi
  HOME_DIR="$(getent passwd "$RUN_USER" | cut -d: -f6)"
  [ -d "$HOME_DIR" ] || install -d -o "$RUN_USER" -g "$RUN_USER" "$HOME_DIR"
  chmod 750 "$HOME_DIR"
  # 2) linger
  loginctl enable-linger "$RUN_USER"
  RUN_UID="$(id -u "$RUN_USER")"
  for _ in $(seq 1 50); do [ -S "/run/user/$RUN_UID/bus" ] && break; sleep 0.2; done
  [ -S "/run/user/$RUN_UID/bus" ] || die "run-user の user manager が起きない（linger の後に /run/user/$RUN_UID/bus が無い）"
  as_run() { runuser -u "$RUN_USER" -- env HOME="$HOME_DIR" XDG_RUNTIME_DIR="/run/user/$RUN_UID" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$RUN_UID/bus" "$@"; }
fi
INSTALL_DIR="$HOME_DIR/web"
CONFIG_DIR="$HOME_DIR/.config/bantou-web"
CONFIG="$CONFIG_DIR/web.json"
BIN="$INSTALL_DIR/node_modules/bantou-web/bin/bantou-web.mjs"

# ---- 3) npm install（run-user として。版は固定） ----
as_run mkdir -p "$INSTALL_DIR" "$CONFIG_DIR"
as_run chmod 700 "$CONFIG_DIR"
cur="$(as_run "$NODE_BIN" "$BIN" --version 2>/dev/null || true)"
if [ "$cur" != "$WEB_VERSION" ] && [ "$cur" != "bantou-web $WEB_VERSION" ]; then
  as_run npm install --no-fund --no-audit --prefix "$INSTALL_DIR" "bantou-web@$WEB_VERSION" >/dev/null
fi
say "bantou-web: $(as_run "$NODE_BIN" "$BIN" --version)"

# ---- 2) config（600）。center.token と proxyKey は argv・env・log に出さない ----
# proxyKey は既存の config に在れば保つ（冪等。nginx 側と食い違わせない）
if [ "$(as_run test -f "$CONFIG" && echo y || echo n)" = y ]; then
  PROXY_KEY="$(as_run "$NODE_BIN" -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(c.guard&&c.guard.proxyKey||"")' "$CONFIG")"
  OLD_TOKEN_SET="$(as_run "$NODE_BIN" -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(c.center&&typeof c.center.token==="string"&&c.center.token.length>=12?"y":"n")' "$CONFIG")"
else
  PROXY_KEY=""; OLD_TOKEN_SET=n
fi
[ -n "$PROXY_KEY" ] || PROXY_KEY="$("$NODE_BIN" -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))')"

TOKEN=""
if [ "$OLD_TOKEN_SET" = y ]; then
  say "center.token は既存の config の物を保つ"
elif [ "$TOKEN_MODE" = stdin ]; then
  say "center.token を標準入力から 1 行読む（表示しない）"
  { IFS= read -r -s TOKEN </dev/tty; } 2>/dev/null || IFS= read -r TOKEN || true
  [ "${#TOKEN}" -ge 12 ] || die "token が 12 文字未満"
else
  # center の POST /auth/key（packages/center/src/client-keys.ts KEY_PATH。kind=desktop）。この host が center の keyRanges の内に要る
  resp="$(curl -sS --max-time 10 -X POST -H 'content-type: application/json' --data '{"kind":"desktop"}' -w '\n%{http_code}' "$CENTER_BASE/auth/key" 2>/dev/null || true)"
  code="${resp##*$'\n'}"; body="${resp%$'\n'*}"
  case "$code" in
    200) TOKEN="$(printf '%s' "$body" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);if(j.kind!=="desktop")process.exit(3);process.stdout.write(j.key)})')" || die "center の応答が desktop の鍵でない" ;;
    403) die "center が鍵を渡さない（この host の address が center の「鍵を渡す IP の範囲」(keyRanges) の外か、Host の許可の外）。center の側で範囲を足してから流し直す" ;;
    000|"") die "center に届かない（--center-url と、center の bind・port・firewall を確かめる）" ;;
    *) die "center が鍵の要求に $code を返した" ;;
  esac
  say "center から desktop の種類の鍵を受け取った（値は表示しない）"
fi

# node が stdin から秘密を受けて config を書く（argv に秘密を載せない）
printf '%s\n%s\n' "$PROXY_KEY" "$TOKEN" | as_run "$NODE_BIN" -e '
const fs=require("fs");const [cfgPath,url,port,team,aud,...emails]=process.argv.slice(1);
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const [proxyKey,token]=s.split("\n");
  let old={};try{old=JSON.parse(fs.readFileSync(cfgPath,"utf8"))}catch{}
  const cfg={center:{url,token:token||(old.center&&old.center.token)},listen:{host:"127.0.0.1",port:Number(port)},
    guard:{team,aud,allowedEmails:emails.map(e=>e.toLowerCase()),proxyKey}};
  const tmp=cfgPath+".new";fs.writeFileSync(tmp,JSON.stringify(cfg,null,2)+"\n",{mode:0o600});fs.chmodSync(tmp,0o600);fs.renameSync(tmp,cfgPath);
});' "$CONFIG" "$CENTER_MCP" "$PORT" "$TEAM" "$AUD" "${EMAILS[@]}"
unset TOKEN
say "config を書いた（600）: $CONFIG"

# ---- 確かめ（host の中で出来る物。8 章 11・13・14・15 の一部） ----
check() {
  local ok=0 h
  h="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:$PORT/api/health" || true)"
  [ "$h" = 403 ] && say "確かめ OK: 共有鍵なしの /api/health は 403" || { say "確かめ NG: 共有鍵なしの /api/health が $h"; ok=1; }
  h="$(printf 'header = "X-Bantou-Proxy-Key: %s"\n' "$PROXY_KEY" | curl -s -K - -w '\n%{http_code}' --max-time 15 "http://127.0.0.1:$PORT/api/health" || true)"
  say "共有鍵ありの /api/health（JWT 無しなので 401 jwt_missing が正しい）: ${h//$'\n'/ → }"
  if ss -tln "sport = :$PORT" | awk 'NR>1{print $4}' | grep -qv '^127\.0\.0\.1:'; then say "確かめ NG: 127.0.0.1 以外でも待ち受けている"; ok=1; else say "確かめ OK: 127.0.0.1:$PORT だけで待ち受け"; fi
  # center へ届くか（web の /api/health は JWT の内側なので、host の中からは center を直に見る。認証なしの /graphql は 401 が「届いた」）
  h="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$CENTER_BASE/graphql" || true)"
  case "$h" in 401) say "確かめ OK: center に届く（認証なしで 401）" ;; 000) say "確かめ NG: center に届かない（到達不可。--center-url・center の bind・keyRanges・経路）"; ok=1 ;; *) say "確かめ 要確認: center の /graphql が $h" ;; esac
  return $ok
}
wait_listen() { for _ in $(seq 1 50); do ss -tln "sport = :$PORT" | grep -q LISTEN && return 0; sleep 0.2; done; return 1; }

if [ "$USER_ONLY" -eq 1 ]; then
  # 試し: 手で起こして確かめ、止める（常駐させない）
  ss -tln "sport = :$PORT" | grep -q LISTEN && die "port $PORT が使用中"
  LOG="$BASE/web.log"
  "$NODE_BIN" "$BIN" --config "$CONFIG" >"$LOG" 2>&1 &
  WEB_PID=$!
  trap 'kill -TERM $WEB_PID 2>/dev/null || true; wait $WEB_PID 2>/dev/null || true' EXIT
  wait_listen || { cat "$LOG" >&2; die "起動しない"; }
  rc=0; check || rc=1
  # center への到達可否（守りの内側の情報なので、host の中の試しでは log を見る）
  sleep 2; say "log の頭:"; sed -n '1,20p' "$LOG" | grep -v -i 'token' || true
  exit $rc
fi

# ---- 6) nginx（root） ----
KEY_FILE="$NGINX_CONF_DIR/bantou-proxy-key.conf"
NGX_GROUP="$(ps -o group= -C nginx 2>/dev/null | sort -u | grep -v '^root$' | head -1 || true)"; NGX_GROUP="${NGX_GROUP:-www-data}"
( umask 027; printf 'proxy_set_header X-Bantou-Proxy-Key "%s";\n' "$PROXY_KEY" >"$KEY_FILE.new" )
chown "root:$NGX_GROUP" "$KEY_FILE.new"; chmod 640 "$KEY_FILE.new"; mv "$KEY_FILE.new" "$KEY_FILE"
if [ -d "$NGINX_CONF_DIR/sites-available" ]; then SITE="$NGINX_CONF_DIR/sites-available/bantou-web"; LINK="$NGINX_CONF_DIR/sites-enabled/bantou-web"; else SITE="$NGINX_CONF_DIR/conf.d/bantou-web.conf"; LINK=""; fi
cat >"$SITE.new" <<NGX
# bantou-web（setup-root.sh が書く。docs/ops/web-install.md 6 章）
map \$http_upgrade \$bantou_connection_upgrade { default upgrade; '' ''; }
server {
    listen 80;
    server_name $HOSTNAME_PUB;
    allow $RELAY_SRC;
    deny  all;
    client_max_body_size 21m;
    location /api/ {
        proxy_pass         http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header   Connection \$bantou_connection_upgrade;
        proxy_set_header   Upgrade    \$http_upgrade;
        proxy_set_header   Host       \$host;
        proxy_set_header   X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_buffering    off;
        proxy_cache        off;
        gzip               off;
        proxy_read_timeout 3600s;
        include $KEY_FILE;
    }
}
NGX
chmod 644 "$SITE.new"
[ -f "$SITE" ] && cp -p "$SITE" "$SITE.bak"
mv "$SITE.new" "$SITE"
[ -n "$LINK" ] && ln -sfn "$SITE" "$LINK"
if nginx -t >/dev/null 2>&1; then systemctl reload nginx; say "nginx: server block を入れて reload した"; else
  nginx -t || true
  if [ -f "$SITE.bak" ]; then mv "$SITE.bak" "$SITE"; else rm -f "$SITE"; [ -n "$LINK" ] && rm -f "$LINK"; fi
  die "nginx -t が通らない（戻した）"
fi

# ---- 4) systemd の user unit（run-user 自身の。4.1） ----
UNIT_DIR="$HOME_DIR/.config/systemd/user"
as_run mkdir -p "$UNIT_DIR"
as_run tee "$UNIT_DIR/bantou-web.service" >/dev/null <<UNIT
[Unit]
Description=bantou web backend

[Service]
Type=simple
WorkingDirectory=$INSTALL_DIR
ExecStart=$NODE_BIN $BIN --config $CONFIG
Restart=on-failure
RestartSec=5
TimeoutStopSec=15

[Install]
WantedBy=default.target
UNIT
as_run systemctl --user daemon-reload
as_run systemctl --user enable bantou-web >/dev/null 2>&1
as_run systemctl --user restart bantou-web
wait_listen || { as_run journalctl --user -u bantou-web -n 30 --no-pager >&2 || true; die "bantou-web が待ち受けない"; }
say "Linger: $(loginctl show-user "$RUN_USER" -p Linger --value)"
rc=0; check || rc=1
say "残りの確かめ（ブラウザで）: 公開の hostname を開き、Access の login → /api/me が email を返す、/api/health が到達可（web-install.md 8 章）"
exit $rc
