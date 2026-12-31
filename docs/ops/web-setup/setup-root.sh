#!/usr/bin/env bash
# bantou-web の設置 kit（docs/ops/web-install.md の 0.1・3〜8 章を 1 本にした物）。冪等。
# 使い方は同じ dir の README.md。実値（host 名・IP・email・token・Cloudflare の識別子）はこの file に書かない。全部引数で受ける。
#
# root で流す（既定）: run-user の作成・linger・nginx の server block と鍵の file を作り、
#   run-user として npm install・config・systemd の user unit・起動・確かめをする。
# --user-only: root の段を全部飛ばし、今の user で run-user の段（install・config・手で起動して確かめ・止める）だけを流す（試し用）。
set -Eeuo pipefail
umask 077
# 本体は main に入れ、最後の行で呼ぶ（curl | bash が途中で切れても、届いた所までを流さない）
main() {
trap 'echo "setup: 止めた: line $LINENO" >&2; web_restore; [ "${R_ROLLBACK:-0}" -eq 0 ] || r_rollback' ERR

WEB_VERSION="0.1.94"
RUN_USER="bantou-web"
PORT="8787"
TEAM="" AUD="" HOSTNAME_PUB="" CENTER_URL="" RELAY_SRC="127.0.0.1"
EMAILS=()
TOKEN_MODE="center-key"   # center-key: center の POST /auth/key で 202 の上で鍵を取る。stdin: 標準入力から 1 行読む
USER_ONLY=0
BASE=""                   # --user-only の時の置き場（既定 ./bantou-web-try）
NGINX_CONF_DIR="/etc/nginx"
NODE_VERSION="22.24.0"    # system の node が 22 未満の時に run-user の HOME へ入れる公式 build（nodejs.org の linux-x64）
CF_VERSION="2026.12.0"    # cloudflared の公式 release の .deb（amd64）。sha256 は release の notes の値
NODE_SHA256="d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2"  # node-v$NODE_VERSION-linux-x64.tar.xz（SHASUMS256.txt の値を固定）
CF_DEB_SHA256="463f9762f77350d19cccfa2e8a518f7d69465af9532ef68427c6d1f740c5417d"
TUNNEL=1                  # --no-tunnel で cloudflared の段を飛ばす
RESET_TUNNEL_TOKEN=0      # --reset-tunnel-token: 保存した tunnel の token を聞き直して置き換える
RESET_CENTER_TOKEN=0      # --reset-center-token: config の center.token を保たず取り直す（--token-stdin なら聞き直す）
TUNNEL_MODE_SET=0
TUNNEL_MODE="token"       # --tunnel-mode token|login。token: 画面で作った tunnel の token を /dev/tty から読む。login: cloudflared tunnel login で cert を取り、tunnel を作る
LOGIN_TIMEOUT_SEC=900     # --login-timeout-sec: login の承認を待つ秒数
TUNNEL_NAME=""            # --tunnel-name: login の道の tunnel の名前。既定は bantou-web-<この host の短い hostname>
ADOPT_TUNNEL=0            # --adopt-tunnel: 同じ名前の tunnel が在り、この host に credentials が無い時に、取り直して引き継ぐ
KEEP_CERT=0               # --keep-cert: login の cert を tunnel と DNS の用意の後も残す（既定は消す）
REROUTE_DNS=0             # --reroute-dns: 流し直しでも DNS をやり直す（cert が無ければ login からやり直す）
CF_DRY_SET=0
CF_DRY_DIR=""             # --cf-dry-dir <dir>（test 用）: root 無しで cloudflared の段だけを <dir> の中へ流す（systemctl・.deb の install はしない）
CF_DL=""
ROOTLESS=0                # --rootless: root 無しで、今の一般 user の下（専用の dir）に全部を置く（login の道・nginx は専用の process）
ROOTLESS_UNINSTALL=0      # --rootless-uninstall: rootless の 3 つの user unit と専用の dir を消す
RDIR=""                   # --dir: rootless の専用の dir（既定 ~/.local/share/bantou-web）
NGINX_PORT="8788"         # --nginx-port: rootless の nginx が 127.0.0.1 で待ち受ける port
NGINX_BIND="127.0.0.1"    # --nginx-bind: rootless の nginx の listen の address（既定 127.0.0.1。web 自体は常に 127.0.0.1）
NGINX_ALLOW=()            # --nginx-allow: nginx が許す接続元（何回でも。127.0.0.1 は常に許し、他は deny all）
R_MARK="# bantou-web-rootless: setup-root.sh --rootless が書いた unit（この行を消すと kit は上書き・削除しない）"
R_ROLLBACK=0 R_NEW_STOP=() R_NEW_DISABLE=()
R_ONLY_OPTS=()            # rootless だけの引数（rootless でない道で渡されたら止まる）
NGINX_BIN=""              # --nginx-bin: rootless の nginx の binary（既定は PATH・/usr/sbin・/usr/local/sbin から探す）
CF_CMD="cloudflared"      # login の道の cloudflared（rootless では専用の dir の下の物）

die() { trap - ERR; echo "setup: 止めた: $*" >&2; web_restore; [ "$R_ROLLBACK" -eq 0 ] || r_rollback; exit 1; }
# 版の入れ替え（web.next → web）は restart の直前に行い、新しい版の起動の確かめが通るまで web.prev を残す
WEB_NEXT=0 WEB_SWAP=0 WEB_WAS_ACTIVE=0
web_swap() { # restart の直前: web → web.prev、web.next → web。この間の INT・TERM も戻しの道へ
  [ "$WEB_NEXT" -eq 1 ] || return 0
  trap 'r_exit 130' INT; trap 'r_exit 143' TERM
  WEB_WAS_ACTIVE=0
  if [ "$USER_ONLY" -eq 0 ] && as_run systemctl --user is-active -q bantou-web 2>/dev/null; then WEB_WAS_ACTIVE=1; fi
  WEB_SWAP=1
  [ ! -e "$INSTALL_DIR" ] || as_run mv "$INSTALL_DIR" "$INSTALL_DIR.prev"
  as_run mv "$INSTALL_DIR.next" "$INSTALL_DIR"
  WEB_NEXT=0
  say "bantou-web: $WEB_VERSION に入れ替えた（前の版は $INSTALL_DIR.prev。起動の確かめが通るまで残す）"
}
web_restore() { # 入れ替えの後の失敗（die・ERR・INT・TERM）: 前の版へ戻し、前から active だった unit を前の版で restart する
  [ "${WEB_SWAP:-0}" -eq 1 ] || return 0
  WEB_SWAP=0
  if [ -e "$INSTALL_DIR.prev" ]; then
    as_run rm -rf "$INSTALL_DIR" || true; as_run mv "$INSTALL_DIR.prev" "$INSTALL_DIR" || true
    echo "setup: 戻した: $INSTALL_DIR を前の版に戻した" >&2
    if [ "$WEB_WAS_ACTIVE" -eq 1 ]; then
      if as_run systemctl --user restart bantou-web >/dev/null 2>&1; then echo "setup: 戻した: 前から active だった bantou-web を前の版で restart した" >&2
      else echo "setup: 戻しの restart が失敗: bantou-web（journalctl --user -u bantou-web を見る）" >&2; fi
    fi
  else echo "setup: 戻せない: 前の版（$INSTALL_DIR.prev）が無い（初めて入れた時。新しい版のまま）" >&2; fi
  as_run rm -rf "$INSTALL_DIR.next" || true
}
web_commit() { # 新しい版の起動の確かめが通った: web.prev を消す
  [ "$WEB_SWAP" -eq 1 ] || return 0
  WEB_SWAP=0; as_run rm -rf "$INSTALL_DIR.prev"
  [ "$ROOTLESS" -eq 1 ] || trap - INT TERM
}
r_rollback() { # rootless の途中の失敗（die・errexit・INT・TERM）: 今回新しく起動・enable した unit だけを止めて disable する（専用の dir は残す）
  [ "${R_ROLLBACK:-0}" -eq 1 ] || return 0   # 2 重に呼ばれても 1 回だけ
  R_ROLLBACK=0
  local u
  for u in "${R_NEW_STOP[@]}"; do systemctl --user stop "$u.service" >/dev/null 2>&1 || true; echo "setup: 戻した: 今回起動した $u を止めた" >&2; done
  for u in "${R_NEW_DISABLE[@]}"; do systemctl --user disable "$u.service" >/dev/null 2>&1 || true; echo "setup: 戻した: 今回 enable した $u を disable した" >&2; done
  echo "setup: 専用の dir（$RDIR）は残した（直して流し直せる。片付けは --rootless-uninstall）" >&2
}
r_exit() { trap - ERR INT TERM; web_restore; [ "${R_ROLLBACK:-0}" -eq 0 ] || r_rollback; exit "$1"; }  # INT・TERM: 戻しが要れば戻して止まる
say() { echo "setup: $*"; }
# 出力は成功の時だけ捨てる。失敗の時は出してから止める
quiet() { local out rc=0; out="$("$@" 2>&1)" || rc=$?; [ "$rc" -eq 0 ] || { printf '%s\n' "$out" >&2; die "失敗（rc=$rc）: $*"; }; }

usage() {
  cat <<'U'
setup-root.sh --team <team> --aud <aud-tag> --email <email> [--email <email>...]
              --center-url <http://<center-host>:<port>> --hostname <公開の hostname>
              [--run-user bantou-web] [--port 8787] [--relay-source 127.0.0.1]
              [--token-stdin] [--no-tunnel] [--user-only [--base <dir>]]
              [--reset-tunnel-token] [--reset-center-token]
              [--tunnel-mode token|login] [--login-timeout-sec 900]
              [--tunnel-name bantou-web-<host>] [--adopt-tunnel] [--keep-cert] [--reroute-dns]
setup-root.sh --rootless ...（上と同じ引数。root 無し。--tunnel-mode は login だけ）
              [--dir ~/.local/share/bantou-web] [--nginx-port 8788] [--nginx-bin <path>]
              [--nginx-bind 127.0.0.1] [--nginx-allow <addr|cidr>...]
（どの道でも）[--web-version 0.1.94]  入れる bantou-web の版。違う版が入っていれば入れ替えて restart する
setup-root.sh --rootless-uninstall [--dir ~/.local/share/bantou-web]
秘密（center の token・tunnel の token）は /dev/tty から読む（引数にしない）。
--tunnel-mode login では tunnel の token を使わない（cloudflared tunnel login の承認の URL を
「setup: CLOUDFLARE-LOGIN-URL <url>」の 1 行で出し、承認を待つ）。
U
}

while [ $# -gt 0 ]; do
  case "$1" in   # 値を取る引数で、値が無い（最後の引数）時は止まる
    --team|--aud|--email|--center-url|--hostname|--run-user|--port|--relay-source|--base|--tunnel-mode|--login-timeout-sec|--cf-dry-dir|--tunnel-name|--dir|--nginx-port|--nginx-bind|--nginx-allow|--nginx-bin|--web-version)
      [ $# -ge 2 ] || { usage >&2; die "$1 に値が無い（例: $1 <値>）"; } ;;
  esac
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
    --tunnel) TUNNEL=1; shift ;;
    --no-tunnel) TUNNEL=0; shift ;;
    --reset-tunnel-token) RESET_TUNNEL_TOKEN=1; shift ;;
    --reset-center-token) RESET_CENTER_TOKEN=1; shift ;;
    --user-only) USER_ONLY=1; shift ;;
    --base) BASE="${2:-}"; shift 2 ;;
    --tunnel-mode) TUNNEL_MODE="${2:-}"; TUNNEL_MODE_SET=1; shift 2 ;;
    --login-timeout-sec) LOGIN_TIMEOUT_SEC="${2:-}"; shift 2 ;;
    --cf-dry-dir) CF_DRY_DIR="${2:-}"; CF_DRY_SET=1; shift 2 ;;
    --tunnel-name) TUNNEL_NAME="${2:-}"; shift 2 ;;
    --adopt-tunnel) ADOPT_TUNNEL=1; shift ;;
    --keep-cert) KEEP_CERT=1; shift ;;
    --reroute-dns) REROUTE_DNS=1; shift ;;
    --rootless) ROOTLESS=1; shift ;;
    --rootless-uninstall) ROOTLESS_UNINSTALL=1; shift ;;
    --dir) RDIR="${2:-}"; R_ONLY_OPTS+=("$1"); shift 2 ;;
    --nginx-port) NGINX_PORT="${2:-}"; R_ONLY_OPTS+=("$1"); shift 2 ;;
    --nginx-bind) NGINX_BIND="${2:-}"; R_ONLY_OPTS+=("$1"); shift 2 ;;
    --nginx-allow) NGINX_ALLOW+=("${2:-}"); R_ONLY_OPTS+=("$1"); shift 2 ;;
    --nginx-bin) NGINX_BIN="${2:-}"; R_ONLY_OPTS+=("$1"); shift 2 ;;
    --web-version) WEB_VERSION="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "知らない引数: $1" ;;
  esac
done
[[ "$WEB_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "--web-version は x.y.z（数字と点だけ）"
if [ "$ROOTLESS" -eq 0 ] && [ "$ROOTLESS_UNINSTALL" -eq 0 ] && [ "${#R_ONLY_OPTS[@]}" -gt 0 ]; then
  die "${R_ONLY_OPTS[*]} は --rootless（--dir は --rootless-uninstall も）の時だけの引数。この道では使わない（外して流すか --rootless を付ける）"
fi

# ---- rootless の前置き（root の道・token の道は通らない） ----
if [ "$ROOTLESS" -eq 1 ] || [ "$ROOTLESS_UNINSTALL" -eq 1 ]; then
  [ "$(id -u)" -ne 0 ] || die "--rootless は root で流さない（一般 user で流す）"
  [ -n "${HOME:-}" ] || die "HOME が空（--rootless・--rootless-uninstall は HOME の下に置く・片付けるので、HOME を決めてから流す）"
  RDIR="$(realpath -m "${RDIR:-$HOME/.local/share/bantou-web}")"
  case "$RDIR" in "$HOME"/?*) ;; *) die "--dir は HOME の下の dir" ;; esac
  R_UNITS=(bantou-web-cloudflared bantou-web-nginx bantou-web)
  R_UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
  r_marked() { [ "$(head -n 1 "$R_UNIT_DIR/$1.service" 2>/dev/null || true)" = "$R_MARK" ]; }
fi
if [ "$ROOTLESS_UNINSTALL" -eq 1 ]; then
  R_SKIPPED=()
  for u in "${R_UNITS[@]}"; do
    if [ -e "$R_UNIT_DIR/$u.service" ] && ! r_marked "$u"; then say "$R_UNIT_DIR/$u.service にこの kit の印が無いので、止めない・消さない"; R_SKIPPED+=("$u"); continue; fi
    [ -e "$R_UNIT_DIR/$u.service" ] || continue
    systemctl --user disable --now "$u.service" >/dev/null 2>&1 || true
    rm -f "$R_UNIT_DIR/$u.service"
  done
  systemctl --user daemon-reload || true
  for u in "${R_UNITS[@]}"; do systemctl --user reset-failed "$u.service" >/dev/null 2>&1 || true; done
  # 印の無い dir は消さない（--dir の誤りで HOME の下の他の物を消さない）
  if [ -e "$RDIR/.bantou-web-rootless" ]; then rm -rf "$RDIR"; elif [ -e "$RDIR" ]; then die "$RDIR にこのscriptの置き場の印（.bantou-web-rootless）が無いので消さない（unit は外した）"; fi
  say "rootless を片付けた（印の在る user unit と $RDIR を消した）"
  [ "${#R_SKIPPED[@]}" -eq 0 ] || say "注意: 印の無い unit を飛ばした（残っている）: ${R_SKIPPED[*]}（この kit の物でなければそのまま。この kit の物なら手で止めて消す）"
  say "残る物: Cloudflare の側の tunnel（bantou-web-<host> など）と DNS の record は消していない（要らなければ Cloudflare の画面で消す）"
  exit 0
fi
if [ "$ROOTLESS" -eq 1 ]; then
  [ "$USER_ONLY" -eq 0 ] || die "--rootless と --user-only は一緒に使わない"
  [ -z "$CF_DRY_DIR" ] || die "--rootless と --cf-dry-dir は一緒に使わない"
  [ "$TUNNEL_MODE_SET" -eq 0 ] || [ "$TUNNEL_MODE" = login ] || die "--rootless の tunnel は login の道だけ（--tunnel-mode token は root の道で使う。--tunnel-mode を外すか login にする）"
  TUNNEL_MODE=login   # rootless の tunnel は login の道だけ
  [[ "$NGINX_PORT" =~ ^[0-9]+$ ]] && [ "$NGINX_PORT" -ge 1 ] && [ "$NGINX_PORT" -le 65535 ] || die "--nginx-port は 1〜65535"
  [ "$NGINX_PORT" != "$PORT" ] || die "--nginx-port と --port が同じ"
  # nginx の listen と allow（web 自体は常に 127.0.0.1 だけ）
  r_addr() { [[ "$1" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || { [[ "$1" == *:* ]] && [[ "$1" =~ ^[0-9A-Fa-f:.]+$ ]]; }; }
  r_loop() { [[ "$1" =~ ^127\. ]] || [ "$1" = ::1 ]; }
  r_addr "$NGINX_BIND" || die "--nginx-bind は IP address（IPv4 か IPv6）"
  case "$NGINX_BIND" in 0.0.0.0|::|0:0:0:0:0:0:0:0) die "--nginx-bind に 0.0.0.0・:: は使わない（listen する address を 1 つ決める）" ;; esac
  for a in "${NGINX_ALLOW[@]}"; do r_addr "${a%/*}" && { [ "$a" = "${a%/*}" ] || [[ "${a##*/}" =~ ^[0-9]{1,3}$ ]]; } || die "--nginx-allow は IP address か CIDR（$a）"; done
  if ! r_loop "$NGINX_BIND"; then
    [ "${#NGINX_ALLOW[@]}" -gt 0 ] || die "--nginx-bind $NGINX_BIND は loopback でない。守り無しで LAN に開かない（--nginx-allow で許す接続元を 1 つ以上渡す）"
    [ "$TUNNEL" -eq 0 ] || die "--nginx-bind を loopback 以外にする時は --no-tunnel で流す（cloudflared は 127.0.0.1 の nginx へつなぐ形だけ）"
  fi
  [[ "$NGINX_BIND" == *:* ]] && NGINX_LISTEN="[$NGINX_BIND]:$NGINX_PORT" || NGINX_LISTEN="$NGINX_BIND:$NGINX_PORT"
fi

# ---- 引数の検査 ----
[[ "$TEAM" =~ ^[A-Za-z0-9-]+$ ]] || die "--team は英数字と - だけ"
[[ "$AUD" =~ ^[A-Za-z0-9]+$ ]] || die "--aud は Access application の AUD tag（英数字）"
[ "${#EMAILS[@]}" -gt 0 ] || die "--email を 1 つ以上"
for e in "${EMAILS[@]}"; do [[ "$e" =~ ^[^@[:space:]\"]+@[^@[:space:]\"]+$ ]] || die "--email の形が誤り"; done
[[ "$CENTER_URL" =~ ^https?://[^/@[:space:]]+(/.*)?$ ]] || die "--center-url は http(s)://<host>:<port>（userinfo なし）"
[[ "$PORT" =~ ^[0-9]+$ ]] && [ "$PORT" -ge 1 ] && [ "$PORT" -le 65535 ] || die "--port は 1〜65535"
[[ "$RUN_USER" =~ ^[a-z_][a-z0-9_-]*$ ]] || die "--run-user の形が誤り"
[[ "$TUNNEL_MODE" =~ ^(token|login)$ ]] || die "--tunnel-mode は token か login"
[[ "$LOGIN_TIMEOUT_SEC" =~ ^[0-9]+$ ]] && [ "$LOGIN_TIMEOUT_SEC" -ge 1 ] || die "--login-timeout-sec は 1 以上の秒数"
[ "$CF_DRY_SET" -eq 0 ] || [ -n "$CF_DRY_DIR" ] || die "--cf-dry-dir に dir が無い"
# TUNNEL_NAME は login の道で cloudflared の段が走る時だけ決めて照らす（token の道・--no-tunnel・--user-only では使わない）
if [ "$TUNNEL_MODE" = login ] && { [ -n "$CF_DRY_DIR" ] || { [ "$TUNNEL" -eq 1 ] && [ "$USER_ONLY" -eq 0 ]; }; }; then
  [ -n "$TUNNEL_NAME" ] || TUNNEL_NAME="bantou-web-$(hostname -s 2>/dev/null || uname -n | cut -d. -f1)"
  [[ "$TUNNEL_NAME" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || die "--tunnel-name の形が誤り（英数字・. _ -）"
fi
if [ "$USER_ONLY" -eq 0 ]; then
  [[ "$HOSTNAME_PUB" =~ ^[A-Za-z0-9.-]+$ ]] || die "--hostname は公開の hostname"
  [[ "$RELAY_SRC" =~ ^[0-9A-Fa-f.:/]+$ ]] || die "--relay-source は IP か CIDR"
fi
CENTER_BASE="${CENTER_URL%/}"; CENTER_BASE="${CENTER_BASE%/mcp}"
CENTER_MCP="$CENTER_BASE/mcp"

command -v curl >/dev/null || die "curl が無い"
command -v openssl >/dev/null || die "openssl が無い"

# 秘密を /dev/tty から読む（curl ... | sudo bash では stdin が script なので）
read_secret() { # $1=案内 → 標準出力に値
  local v=""
  # [ -r /dev/tty ] は端末の無い時（ssh -T など）も通るので、実際に開けるかで見る
  { exec 3<>/dev/tty; } 2>/dev/null || die "端末が要る（秘密を端末から読む）。ssh -t で入り直して流す"
  printf 'setup: %s（表示しない。貼って Enter）: ' "$1" >&3
  IFS= read -r -s v <&3 || true; printf '\n' >&3
  exec 3<&-
  printf '%s' "$v"
}

# ---- 7) cloudflared の段（本体は後で呼ぶ。--cf-dry-dir の時はここだけを root 無しで流す） ----
# token の道: token は /dev/tty から読み、root だけが読める file（600）に置く
# login の道: cloudflared tunnel login の cert と tunnel の credentials を /etc/cloudflared（dir 700・file 600）に置き、config.yml で起こす
cf_dir_root() { # $1=dir（700・root）
  if [ -n "$CF_DRY_DIR" ] || [ "$ROOTLESS" -eq 1 ]; then mkdir -p "$1"; chmod 700 "$1"; else install -d -m 700 -o root -g root "$1"; fi
}
cf_own_root() { [ -n "$CF_DRY_DIR" ] || [ "$ROOTLESS" -eq 1 ] || chown root:root "$@"; }
cf_envu() { # CF_ENVU に、cloudflared に効く env（TUNNEL_*・CLOUDFLARED_* など）を外す env の引数を置く
  local v; CF_ENVU=()
  while IFS= read -r v; do
    case "$v" in TUNNEL_*|CLOUDFLARED_*|NO_AUTOUPDATE|ORIGIN_CERT) CF_ENVU+=(-u "$v") ;; esac
  done < <(compgen -e)
}
cf() { # login の道の cloudflared。env を外し、明示して渡す引数だけで呼ぶ
  cf_envu; env "${CF_ENVU[@]}" "$CF_CMD" "$@"
}
CF_LPID="" CF_LHOME=""
cf_login_cleanup() { # login の process と login-home を片付ける（EXIT・INT・TERM で呼ぶ）
  if [ -n "$CF_LPID" ]; then kill -TERM "$CF_LPID" 2>/dev/null || true; wait "$CF_LPID" 2>/dev/null || true; CF_LPID=""; fi
  if [ -n "$CF_LHOME" ]; then rm -rf "$CF_LHOME"; CF_LHOME=""; fi
}
cf_login() { # cert を $CF_CERT（自分専用の置き場）に置く（在れば飛ばす）
  if [ -s "$CF_CERT" ]; then say "cloudflared: cert は既存の物を使う（login を飛ばす）: $CF_CERT"; return 0; fi
  local log url="" waited=0
  CF_LHOME="$CF_DIR/login-home"
  trap 'cf_login_cleanup' EXIT
  trap 'cf_login_cleanup; trap - EXIT; r_exit 130' INT
  trap 'cf_login_cleanup; trap - EXIT; r_exit 143' TERM
  rm -rf "$CF_LHOME"; cf_dir_root "$CF_LHOME"
  log="$CF_LHOME/login.log"
  # cert は HOME/.cloudflared/cert.pem に出来る。HOME を root だけの dir にして、そこから CF_CERT へ移す
  cf_envu
  ( umask 077; exec env "${CF_ENVU[@]}" HOME="$CF_LHOME" "$CF_CMD" tunnel login </dev/null >"$log" 2>&1 ) &
  CF_LPID=$!
  while :; do
    if [ -z "$url" ]; then
      url="$(grep -Eo 'https://[^[:space:]]+' "$log" 2>/dev/null | head -1 || true)"
      [ -n "$url" ] && echo "setup: CLOUDFLARE-LOGIN-URL $url"
    fi
    [ -s "$CF_LHOME/.cloudflared/cert.pem" ] && break
    if ! kill -0 "$CF_LPID" 2>/dev/null; then
      sleep 1; [ -s "$CF_LHOME/.cloudflared/cert.pem" ] && break
      sed -n '1,20p' "$log" >&2; die "cloudflared tunnel login が cert を作らずに終わった"
    fi
    if [ "$waited" -ge "$LOGIN_TIMEOUT_SEC" ]; then
      die "Cloudflare の login の承認が ${LOGIN_TIMEOUT_SEC} 秒の内に来なかった（URL を開いて承認し、同じ 1 行を流し直す。待ちは --login-timeout-sec で変える）"
    fi
    sleep 1; waited=$((waited + 1))
  done
  # cert を見つけた後、login の process の終わりを待つのは 10 秒まで（過ぎたら止めて進む）
  waited=0
  while kill -0 "$CF_LPID" 2>/dev/null && [ "$waited" -lt 10 ]; do sleep 1; waited=$((waited + 1)); done
  kill -TERM "$CF_LPID" 2>/dev/null || true
  wait "$CF_LPID" 2>/dev/null || true; CF_LPID=""
  install -m 600 "$CF_LHOME/.cloudflared/cert.pem" "$CF_CERT.new"; cf_own_root "$CF_CERT.new"; mv "$CF_CERT.new" "$CF_CERT"
  cf_login_cleanup; trap - EXIT INT TERM
  [ "${R_ROLLBACK:-0}" -eq 0 ] || { trap 'r_exit 130' INT; trap 'r_exit 143' TERM; }   # rootless の戻しの trap に戻す
  say "cloudflared: login が承認され、cert を置いた（600）: $CF_CERT"
}
cf_tunnel_id() { # 名前で tunnel の id を探し TID に置く（無ければ空）。list の失敗は止まる
  local out
  out="$(cf tunnel --origincert "$CF_CERT" list --name "$TUNNEL_NAME" --output json 2>&1)" \
    || { printf '%s\n' "$out" >&2; die "cloudflared tunnel list が失敗した（tunnel の有無を確かめられない）"; }
  TID="$(printf '%s' "$out" | grep -Eo '"id"[[:space:]]*:[[:space:]]*"[0-9a-fA-F-]{36}"' | head -1 | grep -Eo '[0-9a-fA-F-]{36}' || true)"
}
cf_route_dns() {
  local out fq
  if out="$(cf tunnel --origincert "$CF_CERT" route dns "$TUNNEL_NAME" "$HOSTNAME_PUB" 2>&1)"; then
    fq="$(printf '%s\n' "$out" | sed -nE 's/.*Added CNAME ([A-Za-z0-9.-]+).*/\1/p; s/.*[[:space:]]([A-Za-z0-9.-]+) is already configured.*/\1/p' | head -1)"
    if [ -z "$fq" ]; then
      say "cloudflared: route dns の出力から FQDN を読めなかった（照合せずに進む）: $(printf '%s' "$out" | tail -1)"
    elif [ "${fq,,}" != "${HOSTNAME_PUB,,}" ]; then
      printf '%s\n' "$out" >&2
      die "route dns が向けた名前 $fq が --hostname $HOSTNAME_PUB と違う（zone の外の名前は zone の下に付けられる。--hostname を zone の中の FQDN にし、Cloudflare の DNS で $fq を確かめて要らなければ消す）"
    else
      say "cloudflared: DNS $HOSTNAME_PUB → tunnel $TUNNEL_NAME（$(printf '%s' "$out" | grep -qi 'already' && echo 既に在る || echo 足した)）"
    fi
  else
    printf '%s\n' "$out" >&2
    die "DNS の record $HOSTNAME_PUB を tunnel $TUNNEL_NAME へ向けられない（別の tunnel・record を指す物が既に在る時は上書きしない。Cloudflare の DNS で確かめ、要らない record を消してから流し直す）"
  fi
}
tunnel_stage() {
  local out tid cur_host cred_ok
  if [ -n "$CF_DRY_DIR" ]; then
    CF_DIR="$CF_DRY_DIR/cloudflared"; CF_UNIT="$CF_DRY_DIR/cloudflared-bantou-web.service"
  elif [ "$ROOTLESS" -eq 1 ]; then
    CF_DIR="$RDIR/cloudflared"; CF_UNIT="$R_UNIT_DIR/bantou-web-cloudflared.service"
    CF_CMD="$RDIR/bin/cloudflared"
  else
    CF_DIR="/etc/cloudflared"; CF_UNIT="/etc/systemd/system/cloudflared-bantou-web.service"
  fi
  CF_TOKEN_FILE="$CF_DIR/bantou-web.token"; CF_CERT="$CF_DIR/bantou-web-cert.pem"; CF_CRED="$CF_DIR/$TUNNEL_NAME.json"; CF_CONFIG="$CF_DIR/$TUNNEL_NAME.yml"
  if [ "$TUNNEL_MODE" = login ]; then cur_cf="$(cf --version 2>/dev/null | awk '{print $3}' || true)"; else cur_cf="$(cloudflared --version 2>/dev/null | awk '{print $3}' || true)"; fi
  if [ "$ROOTLESS" -eq 1 ] && [ "$cur_cf" != "$CF_VERSION" ]; then
    # rootless: 公式の .deb を sha256 で照合し、dpkg-deb -x で専用の dir の下へ取り出す（install しない）
    [ "$(uname -m)" = x86_64 ] || die "cloudflared の .deb の段は amd64 だけ"
    command -v dpkg-deb >/dev/null || die "dpkg-deb が無い（cloudflared の .deb を取り出すのに要る）"
    CF_DL="$RDIR/.dl-cloudflared"; rm -rf "$CF_DL"; mkdir -p "$CF_DL" "$RDIR/bin"
    curl -fsSL --max-time 300 -o "$CF_DL/cloudflared.deb" "https://github.com/cloudflare/cloudflared/releases/download/$CF_VERSION/cloudflared-linux-amd64.deb" || { rm -rf "$CF_DL"; die "cloudflared の download に失敗"; }
    echo "$CF_DEB_SHA256  $CF_DL/cloudflared.deb" | sha256sum -c --status || { rm -rf "$CF_DL"; die "cloudflared の .deb の sha256 が合わない"; }
    say "cloudflared: .deb の sha256 を照合した（OK）"
    quiet dpkg-deb -x "$CF_DL/cloudflared.deb" "$CF_DL/x"
    install -m 700 "$CF_DL/x/usr/bin/cloudflared" "$CF_CMD.new"; mv "$CF_CMD.new" "$CF_CMD"
    rm -rf "$CF_DL"; CF_DL=""
    cur_cf="$(cf --version 2>/dev/null | awk '{print $3}' || true)"
    [ "$cur_cf" = "$CF_VERSION" ] || die "取り出した cloudflared の版が $CF_VERSION でない（${cur_cf:-動かない}）"
  fi
  if [ -z "$CF_DRY_DIR" ] && [ "$ROOTLESS" -eq 0 ] && [ "$cur_cf" != "$CF_VERSION" ]; then
    [ "$(dpkg --print-architecture 2>/dev/null)" = amd64 ] || die "cloudflared の .deb の段は amd64 だけ"
    CF_DL="$(mktemp -d /root/.cloudflared-dl.XXXXXX)"
    trap 'rm -rf "$CF_DL"' EXIT
    curl -fsSL --max-time 300 -o "$CF_DL/cloudflared.deb" "https://github.com/cloudflare/cloudflared/releases/download/$CF_VERSION/cloudflared-linux-amd64.deb" || { rm -rf "$CF_DL"; die "cloudflared の download に失敗"; }
    echo "$CF_DEB_SHA256  $CF_DL/cloudflared.deb" | sha256sum -c --status || { rm -rf "$CF_DL"; die "cloudflared の .deb の sha256 が合わない"; }
    say "cloudflared: .deb の sha256 を照合した（OK）"
    quiet dpkg -i "$CF_DL/cloudflared.deb"; rm -rf "$CF_DL"; CF_DL=""; trap - EXIT
  fi
  command -v "$CF_CMD" >/dev/null || die "cloudflared が無い"
  cf_dir_root "$CF_DIR"
  CF_BIN="$(command -v "$CF_CMD")"
  if [ "$TUNNEL_MODE" = token ]; then
    cloudflared tunnel run --help 2>&1 | grep -q -- '--token-file' || die "この cloudflared は --token-file を持たない"
    if [ ! -s "$CF_TOKEN_FILE" ] || [ "$RESET_TUNNEL_TOKEN" -eq 1 ]; then
      T="$(read_secret "Cloudflare の tunnel の token（画面の Install connector の token）")" || exit 1
      [ "${#T}" -ge 20 ] || die "tunnel の token が短すぎる"
      ( umask 077; printf '%s' "$T" >"$CF_TOKEN_FILE.new" ); unset T
      cf_own_root "$CF_TOKEN_FILE.new"; chmod 600 "$CF_TOKEN_FILE.new"; mv "$CF_TOKEN_FILE.new" "$CF_TOKEN_FILE"
    else
      say "tunnel の token は既存の file の物を保つ"
    fi
    CF_EXEC="$CF_BIN --no-autoupdate tunnel run --token-file $CF_TOKEN_FILE"
  else
    [ "$RESET_TUNNEL_TOKEN" -eq 1 ] && say "cloudflared: --reset-tunnel-token は --tunnel-mode login では効かない（token を使わない）"
    if [ -s "$CF_CRED" ] && [ -s "$CF_CONFIG" ] && [ "$REROUTE_DNS" -eq 0 ]; then
      # 流し直し: この host に credentials と config が在る。login・create・route を飛ばし、config と unit を確かめる（cert は要らない）
      tid="$(sed -nE 's/^tunnel:[[:space:]]*([0-9a-fA-F-]{36})[[:space:]]*$/\1/p' "$CF_CONFIG" | head -1)"
      [ -n "$tid" ] || die "既存の config に tunnel の id が無い: $CF_CONFIG（消してから流し直すか --reroute-dns を付ける）"
      grep -qi "\"TunnelID\"[[:space:]]*:[[:space:]]*\"$tid\"" "$CF_CRED" || die "credentials の TunnelID が config の tunnel（$tid）と合わない: $CF_CRED"
      cur_host="$(sed -nE 's/^[[:space:]]*-[[:space:]]*hostname:[[:space:]]*([A-Za-z0-9.-]+)[[:space:]]*$/\1/p' "$CF_CONFIG" | head -1)"
      if [ "${cur_host,,}" != "${HOSTNAME_PUB,,}" ]; then
        die "既存の config の hostname（${cur_host:-無し}）が --hostname $HOSTNAME_PUB と違う（config は書き換えない。DNS の record も向け直すので --reroute-dns を付けて流し直す）"
      fi
      say "cloudflared: credentials と config が既に在る（login・create・route を飛ばす。DNS をやり直す時は --reroute-dns）"
    else
      cf_login
      cf_tunnel_id; tid="$TID"
      if [ -n "$tid" ]; then
        cred_ok=0
        [ -s "$CF_CRED" ] && grep -qi "\"TunnelID\"[[:space:]]*:[[:space:]]*\"$tid\"" "$CF_CRED" && cred_ok=1
        if [ "$cred_ok" -eq 0 ]; then
          if [ "$ADOPT_TUNNEL" -ne 1 ]; then
            if [ -s "$CF_CRED" ]; then
              die "この host の credentials の TunnelID が Cloudflare の tunnel $TUNNEL_NAME（$tid）と合わない: $CF_CRED（同じ名前の tunnel が作り直されたか、別の tunnel の credentials。この tunnel を引き継ぐなら --adopt-tunnel を付ける。別の tunnel にするなら別の名前を --tunnel-name で渡す）"
            fi
            die "tunnel $TUNNEL_NAME は既に在るが、この host に credentials が無い（別の host の tunnel かもしれないので加わらない。別の名前を --tunnel-name で渡すか、この tunnel を引き継ぐなら --adopt-tunnel を付ける）"
          fi
          # --adopt-tunnel: 在る tunnel の credentials を cert で取り直す
          out="$(cf tunnel --origincert "$CF_CERT" token --cred-file "$CF_CRED.new" "$TUNNEL_NAME" 2>&1 >/dev/null)" \
            || { rm -f "$CF_CRED.new"; printf '%s\n' "$out" >&2; die "既に在る tunnel $TUNNEL_NAME の credentials を取れない"; }
          chmod 600 "$CF_CRED.new"; cf_own_root "$CF_CRED.new"; mv "$CF_CRED.new" "$CF_CRED"
          say "cloudflared: tunnel $TUNNEL_NAME を引き継いだ（--adopt-tunnel。credentials を取り直した）"
        else
          say "cloudflared: tunnel $TUNNEL_NAME は既に在る（この host の credentials で使う）"
        fi
      else
        out="$(cf tunnel --origincert "$CF_CERT" create --credentials-file "$CF_CRED.new" "$TUNNEL_NAME" 2>&1)" \
          || { rm -f "$CF_CRED.new"; printf '%s\n' "$out" >&2; die "tunnel $TUNNEL_NAME を作れない"; }
        chmod 600 "$CF_CRED.new"; cf_own_root "$CF_CRED.new"; mv "$CF_CRED.new" "$CF_CRED"
        cf_tunnel_id; tid="$TID"
        [ -n "$tid" ] || die "作った tunnel $TUNNEL_NAME の id が引けない"
        say "cloudflared: tunnel $TUNNEL_NAME を作った"
      fi
      chmod 600 "$CF_CRED"
      # DNS: 同じ tunnel を指す record が在れば cloudflared は成功で返す。別の物を指す record は上書きしない（--overwrite-dns を使わない）
      cf_route_dns
    fi
    if [ "$ROOTLESS" -eq 1 ]; then
      # rootless: 専用の nginx（共有鍵を付ける）へつなぎ、cloudflared の側でも Access の JWT を確かめる
      ( umask 077; cat >"$CF_CONFIG.new" <<CFG
# bantou-web の tunnel（setup-root.sh --rootless が書く。run は credentials だけで動く）
tunnel: $tid
credentials-file: $CF_CRED
ingress:
  - hostname: $HOSTNAME_PUB
    service: http://127.0.0.1:$NGINX_PORT
    originRequest:
      access:
        required: true
        teamName: $TEAM
        audTag:
          - $AUD
  - service: http_status:404
CFG
      )
    else
    ( umask 077; cat >"$CF_CONFIG.new" <<CFG
# bantou-web の tunnel（setup-root.sh が書く。--tunnel-mode login。run は credentials だけで動く）
tunnel: $tid
credentials-file: $CF_CRED
ingress:
  - hostname: $HOSTNAME_PUB
    service: http://127.0.0.1:80
  - service: http_status:404
CFG
    )
    fi
    chmod 600 "$CF_CONFIG.new"; cf_own_root "$CF_CONFIG.new"; mv "$CF_CONFIG.new" "$CF_CONFIG"
    out="$(cf tunnel --config "$CF_CONFIG" ingress validate 2>&1)" || { printf '%s\n' "$out" >&2; die "config.yml の ingress が通らない: $CF_CONFIG"; }
    say "cloudflared: config を書いた（600）: $CF_CONFIG"
    if [ "$KEEP_CERT" -eq 0 ] && [ -e "$CF_CERT" ]; then
      rm -f "$CF_CERT"; say "cloudflared: cert を消した（tunnel と DNS の用意が済んだ。残すなら --keep-cert）"
    fi
    CF_EXEC="$CF_BIN --no-autoupdate tunnel --config $CF_CONFIG run"
  fi
  if [ "$ROOTLESS" -eq 1 ]; then
    mkdir -p "$R_UNIT_DIR"
    cat >"$CF_UNIT.new" <<UNIT
$R_MARK
[Unit]
Description=cloudflared tunnel for bantou-web (rootless)
After=bantou-web-nginx.service

[Service]
Type=simple
ExecStart=$CF_EXEC
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
UNIT
    chmod 600 "$CF_UNIT.new"; mv "$CF_UNIT.new" "$CF_UNIT"
    systemctl --user daemon-reload
    quiet systemctl --user enable bantou-web-cloudflared
    CF_SINCE="$(date '+%Y-%m-%d %H:%M:%S')"
    systemctl --user restart bantou-web-cloudflared
    return 0
  fi
  cat >"$CF_UNIT.new" <<UNIT
[Unit]
Description=cloudflared tunnel for bantou-web
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=$CF_EXEC
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
  chmod 644 "$CF_UNIT.new"; mv "$CF_UNIT.new" "$CF_UNIT"
  if [ -n "$CF_DRY_DIR" ]; then say "cf-dry: unit を書いた（systemctl はしない）: $CF_UNIT"; return 0; fi
  systemctl daemon-reload
  quiet systemctl enable cloudflared-bantou-web
  CF_SINCE="$(date '+%Y-%m-%d %H:%M:%S')"
  systemctl restart cloudflared-bantou-web
}

# --cf-dry-dir（test 用）: cloudflared の段だけを root 無しで <dir> の中へ流して止まる
if [ -n "$CF_DRY_DIR" ]; then
  [ "$(id -u)" -ne 0 ] || die "--cf-dry-dir は root で流さない"
  [[ "$HOSTNAME_PUB" =~ ^[A-Za-z0-9.-]+$ ]] || die "--hostname は公開の hostname"
  CF_DRY_DIR="$(realpath -m "$CF_DRY_DIR")"
  tunnel_stage
  exit 0
fi

# ---- 置き場 ----
if [ "$ROOTLESS" -eq 1 ]; then
  # 同じ名前の user unit が在り、この kit の印が無ければ上書きしない
  for u in "${R_UNITS[@]}"; do
    if [ -e "$R_UNIT_DIR/$u.service" ] && ! r_marked "$u"; then die "$R_UNIT_DIR/$u.service が既に在り、この kit の印（先頭の行: $R_MARK）が無い。上書きしない（別の物なら名前が重なる。この kit の物なら消してから流し直す）"; fi
  done
  [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null || true)" = yes ] || say "注意: Linger が yes でない（logout で止まる。loginctl enable-linger は管理者に頼む）"
  # nginx の binary（入れない。無ければ止まる）
  if [ -z "$NGINX_BIN" ]; then
    NGINX_BIN="$(PATH="$PATH:/usr/sbin:/usr/local/sbin" command -v nginx || true)"
  fi
  [ -n "$NGINX_BIN" ] && [ -x "$NGINX_BIN" ] || die "nginx の binary が無い（PATH・/usr/sbin・/usr/local/sbin を見た）。このscriptは入れない。管理者に nginx を入れてもらうか --nginx-bin で渡す"
  if [ -e "$RDIR" ] && [ ! -e "$RDIR/.bantou-web-rootless" ] && [ -n "$(ls -A "$RDIR" 2>/dev/null)" ]; then die "--dir $RDIR は空でなく、このscriptの置き場の印（.bantou-web-rootless）が無い（別の dir を選ぶ）"; fi
  mkdir -p "$RDIR"; chmod 700 "$RDIR"; : >"$RDIR/.bantou-web-rootless"
  HOME_DIR="$RDIR"
  as_run() { "$@"; }
elif [ "$USER_ONLY" -eq 1 ]; then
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
    quiet useradd --system --create-home --shell /usr/sbin/nologin "$RUN_USER"
    say "run-user を作った"
  fi
  HOME_DIR="$(getent passwd "$RUN_USER" | cut -d: -f6)"
  [ -d "$HOME_DIR" ] || install -d -o "$RUN_USER" -g "$RUN_USER" "$HOME_DIR"
  chmod 750 "$HOME_DIR"
  # 2) linger
  quiet loginctl enable-linger "$RUN_USER"
  RUN_UID="$(id -u "$RUN_USER")"
  for _ in $(seq 1 50); do [ -S "/run/user/$RUN_UID/bus" ] && break; sleep 0.2; done
  [ -S "/run/user/$RUN_UID/bus" ] || die "run-user の user manager が起きない（linger の後に /run/user/$RUN_UID/bus が無い）"
  as_run() { runuser -u "$RUN_USER" -- env HOME="$HOME_DIR" XDG_RUNTIME_DIR="/run/user/$RUN_UID" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$RUN_UID/bus" "$@"; }
fi
INSTALL_DIR="$HOME_DIR/web"
CONFIG_DIR="$HOME_DIR/.config/bantou-web"
[ "$ROOTLESS" -eq 0 ] || CONFIG_DIR="$RDIR/config"
CONFIG="$CONFIG_DIR/web.json"
BIN="$INSTALL_DIR/node_modules/bantou-web/bin/bantou-web.mjs"

# ---- node 22 以上（system を変えない。22 未満なら run-user の HOME へ公式 build を入れて SHASUMS256.txt で照合） ----
SYS_MAJOR=0
command -v node >/dev/null && SYS_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
# rootless は PATH・system の node を使わず、いつも専用の dir（$RDIR/.local/node）に固定版を入れる
if [ "$ROOTLESS" -eq 0 ] && [ "$SYS_MAJOR" -ge 22 ] && command -v npm >/dev/null; then
  NODE_BIN="$(command -v node)"; NODE_PATH_DIR="$(dirname "$NODE_BIN")"
  say "node: system の $(node -v) を使う"
else
  [ "$(uname -m)" = x86_64 ] || die "node の公式 build を入れる段は x86_64 だけ（$(uname -m)）"
  command -v xz >/dev/null || die "xz が無い（node の tar.xz を開くのに要る）"
  NODE_NAME="node-v$NODE_VERSION-linux-x64"
  NODE_HOME="$HOME_DIR/.local/node"
  NODE_PATH_DIR="$NODE_HOME/$NODE_NAME/bin"; NODE_BIN="$NODE_PATH_DIR/node"
  if [ "$(as_run "$NODE_BIN" -v 2>/dev/null || true)" != "v$NODE_VERSION" ]; then
    if [ "$ROOTLESS" -eq 1 ]; then say "node: rootless は PATH の node を使わない。公式の v$NODE_VERSION を $NODE_HOME に入れる"
    else say "node: system が 22 未満（$SYS_MAJOR）。公式の v$NODE_VERSION を run-user の HOME に入れる"; fi
    DL="$NODE_HOME/.dl"
    as_run rm -rf "$DL"; as_run mkdir -p "$DL"
    as_run curl -fsSL --max-time 300 -o "$DL/$NODE_NAME.tar.xz" "https://nodejs.org/dist/v$NODE_VERSION/$NODE_NAME.tar.xz" || die "node の download に失敗"
    as_run curl -fsSL --max-time 60 -o "$DL/SHASUMS256.txt" "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt" || die "SHASUMS256.txt の download に失敗"
    [ "$(sha256sum "$DL/$NODE_NAME.tar.xz" | awk '{print $1}')" = "$NODE_SHA256" ] || die "node の tar.xz が script に固定した sha256 と合わない"
    want="$(awk -v f="$NODE_NAME.tar.xz" '$2==f{print $1}' "$DL/SHASUMS256.txt")"
    got="$(sha256sum "$DL/$NODE_NAME.tar.xz" | awk '{print $1}')"
    [ -n "$want" ] && [ "$want" = "$got" ] || die "node の tar.xz が SHASUMS256.txt と合わない"
    say "node: sha256 を固定値と SHASUMS256.txt で照合した（OK）"
    as_run rm -rf "$NODE_HOME/$NODE_NAME"
    as_run tar -xJf "$DL/$NODE_NAME.tar.xz" -C "$NODE_HOME"
    as_run rm -rf "$DL"
  fi
  [ "$(as_run "$NODE_BIN" -v)" = "v$NODE_VERSION" ] || die "入れた node が動かない"
  say "node: $NODE_BIN（v$NODE_VERSION）を使う"
fi
NPM() { as_run env PATH="$NODE_PATH_DIR:/usr/bin:/bin" "$NODE_PATH_DIR/npm" "$@"; }
if [ "$ROOTLESS" -eq 1 ]; then
  # user・system・nvm の npmrc と npm_config_* の env を読ませない（空の userconfig・globalconfig を専用の dir に置く）。registry は公式を明示。cache も専用の dir の下
  : >"$RDIR/npmrc"; : >"$RDIR/npmrc-global"; chmod 600 "$RDIR/npmrc" "$RDIR/npmrc-global"
  NPM_ENVU=()
  for v in $(compgen -e); do case "${v,,}" in npm_config_*) NPM_ENVU+=(-u "$v") ;; esac; done
  NPM() { env "${NPM_ENVU[@]}" PATH="$NODE_PATH_DIR:/usr/bin:/bin" "$NODE_PATH_DIR/npm" \
    --userconfig "$RDIR/npmrc" --globalconfig "$RDIR/npmrc-global" --registry https://registry.npmjs.org/ --cache "$RDIR/npm-cache" "$@"; }
fi

# ---- 3) npm install（run-user として。版は固定） ----
# 前の流し直しが入れ替えの途中で切れた（web が無く web.prev が在る）: web.prev を web に戻してから進む
if [ "$(as_run test -e "$INSTALL_DIR" && echo y || echo n)" = n ] && [ "$(as_run test -e "$INSTALL_DIR.prev" && echo y || echo n)" = y ]; then
  as_run mv "$INSTALL_DIR.prev" "$INSTALL_DIR"; say "bantou-web: 前の流し直しの途中の $INSTALL_DIR.prev を $INSTALL_DIR に戻した"
fi
as_run mkdir -p "$INSTALL_DIR" "$CONFIG_DIR"
as_run chmod 700 "$CONFIG_DIR"
cur="$(as_run "$NODE_BIN" "$BIN" --version 2>/dev/null || true)"
if [ "$cur" != "$WEB_VERSION" ] && [ "$cur" != "bantou-web $WEB_VERSION" ]; then
  # 別の dir（web.next）に入れておき、入れ替えは restart の直前（web_swap）。npm が失敗したら今の版をそのまま残す。動いている unit には触れない
  [ -z "$cur" ] || say "bantou-web: ${cur#bantou-web } → $WEB_VERSION に入れ替える"
  as_run rm -rf "$INSTALL_DIR.next"; as_run mkdir -p "$INSTALL_DIR.next"
  out_="" rc_=0; out_="$(NPM install --no-fund --no-audit --prefix "$INSTALL_DIR.next" "bantou-web@$WEB_VERSION" 2>&1)" || rc_=$?
  if [ "$rc_" -ne 0 ]; then
    printf '%s\n' "$out_" >&2; as_run rm -rf "$INSTALL_DIR.next"
    die "bantou-web@$WEB_VERSION の npm install が失敗（rc=$rc_）。今の版（${cur:-無し}）のまま、unit には触れていない"
  fi
  WEB_NEXT=1
  say "bantou-web: $WEB_VERSION を $INSTALL_DIR.next に入れた（入れ替えは restart の直前）"
else
  say "bantou-web: $(as_run "$NODE_BIN" "$BIN" --version)"
fi
if [ "$ROOTLESS" -eq 1 ]; then
  command -v systemctl >/dev/null || die "systemd が要る"
  systemctl --user show-environment >/dev/null 2>&1 || die "user の systemd に届かない（XDG_RUNTIME_DIR・linger を確かめる）"
fi

# ---- 2) config（600）。center.token と proxyKey は argv・env・log に出さない ----
# proxyKey は既存の config に在れば保つ（冪等。nginx 側と食い違わせない）
if [ "$(as_run test -f "$CONFIG" && echo y || echo n)" = y ]; then
  PROXY_KEY="$(as_run "$NODE_BIN" -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(c.guard&&c.guard.proxyKey||"")' "$CONFIG")"
  [ "$RESET_CENTER_TOKEN" -eq 1 ] && OLD_TOKEN_SET=n || OLD_TOKEN_SET="$(as_run "$NODE_BIN" -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(c.center&&typeof c.center.token==="string"&&c.center.token.length>=12?"y":"n")' "$CONFIG")"
else
  PROXY_KEY=""; OLD_TOKEN_SET=n
fi
# root の段では run-user の書ける node を使わない（乱数は openssl）
[ -n "$PROXY_KEY" ] || PROXY_KEY="$(openssl rand -hex 32)"
[[ "$PROXY_KEY" =~ ^[0-9a-f]{64}$ ]] || die "proxyKey を作れない（openssl rand）"

TOKEN=""
if [ "$OLD_TOKEN_SET" = y ]; then
  say "center.token は既存の config の物を保つ"
elif [ "$TOKEN_MODE" = stdin ] && [ "$ROOTLESS" -eq 1 ]; then
  # rootless: 端末を使わず、標準入力の 1 行を読む（printf ... | setup-root.sh --rootless --token-stdin ...）
  IFS= read -r TOKEN || true
  [ "${#TOKEN}" -ge 12 ] || die "token が 12 文字未満（標準入力の 1 行）"
elif [ "$TOKEN_MODE" = stdin ]; then
  TOKEN="$(read_secret "center の desktop の種類の token")" || exit 1
  [ "${#TOKEN}" -ge 12 ] || die "token が 12 文字未満"
else
  # center の POST /auth/key（packages/center/src/client-keys.ts KEY_PATH。kind=desktop）。この host が center の keyRanges の内に要る
  resp="$(curl -sS --max-time 10 -X POST -H 'content-type: application/json' --data '{"kind":"desktop"}' -w '\n%{http_code}' "$CENTER_BASE/auth/key" 2>/dev/null || true)"
  code="${resp##*$'\n'}"; body="${resp%$'\n'*}"
  case "$code" in
    200) TOKEN="$(printf '%s' "$body" | as_run "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);if(j.kind!=="desktop")process.exit(3);process.stdout.write(j.key)})')" || die "center の応答が desktop の鍵でない" ;;
    403) die "center が鍵を渡さない: この host の address が center の keyRanges（鍵を渡す IP の範囲）か Host の許可の外。center の側で範囲を足して流し直すか、同じ 1 行に --token-stdin を足して流し直し、聞かれたら center の desktop の token を貼る" ;;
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

if [ "$ROOTLESS" -eq 1 ]; then
  # ---- rootless: 専用の nginx（一般 user・専用の conf/pid/log/temp・127.0.0.1:$NGINX_PORT）と 3 つの user unit ----
  NG="$RDIR/nginx"; NG_CONF="$NG/nginx.conf"
  # port の空き: 今 listen しているのが自分の unit（同じ port のまま流し直し）の時だけ飛ばす
  r_port_ours() { # $1=port $2=unit → listen している process が全部その unit の cgroup の中なら 0
    local pids p; pids="$(ss -tlnpH "sport = :$1" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u)"
    [ -n "$pids" ] || return 1
    for p in $pids; do grep -q "/$2\.service\$" "/proc/$p/cgroup" 2>/dev/null || return 1; done
  }
  for p_ in "$PORT:bantou-web" "$NGINX_PORT:bantou-web-nginx"; do
    if ss -tln "sport = :${p_%%:*}" | grep -q LISTEN && ! r_port_ours "${p_%%:*}" "${p_#*:}"; then die "port ${p_%%:*} が他で使用中（--port・--nginx-port で空きを選ぶ）"; fi
  done
  if ! r_loop "$NGINX_BIND"; then ip -o addr show 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | grep -qxF "$NGINX_BIND" || die "--nginx-bind $NGINX_BIND はこの host の address でない"; fi
  # 今回の前の状態（失敗の時、今回新しく起動・enable した物だけを戻す）
  for u in "${R_UNITS[@]}"; do
    [ "$u" = bantou-web-cloudflared ] && [ "$TUNNEL" -eq 0 ] && continue   # --no-tunnel では触れない
    systemctl --user is-active -q "$u" 2>/dev/null || R_NEW_STOP+=("$u")
    systemctl --user is-enabled -q "$u" 2>/dev/null || R_NEW_DISABLE+=("$u")
  done
  R_ROLLBACK=1
  trap 'r_exit 130' INT; trap 'r_exit 143' TERM   # INT・TERM でも戻す（errexit は ERR の trap から。r_rollback は 1 回だけ働く）
  mkdir -p "$NG/logs" "$NG/temp/client_body" "$NG/temp/proxy" "$NG/temp/fastcgi" "$NG/temp/uwsgi" "$NG/temp/scgi"
  chmod 700 "$NG" "$NG/logs" "$NG/temp"
  # 1.18 で動く書き方だけ。/var/log/nginx・/run に書かない。access_log の既定の形は request の header を出さない（鍵は出ない）
  NG_ALLOW="        allow 127.0.0.1;"
  for a in "${NGINX_ALLOW[@]}"; do NG_ALLOW+=$'\n'"        allow $a;"; done
  NG_ALLOW+=$'\n'"        deny all;"
  ( umask 077; cat >"$NG_CONF.new" <<NGX
# bantou-web の中継（setup-root.sh --rootless が書く。system の nginx とは別の process）
worker_processes 1;
daemon off;
pid $NG/nginx.pid;
error_log $NG/logs/error.log warn;
events { worker_connections 512; }
http {
    access_log $NG/logs/access.log;
    client_body_temp_path $NG/temp/client_body;
    proxy_temp_path       $NG/temp/proxy;
    fastcgi_temp_path     $NG/temp/fastcgi;
    uwsgi_temp_path       $NG/temp/uwsgi;
    scgi_temp_path        $NG/temp/scgi;
    map \$http_upgrade \$bantou_connection_upgrade { default upgrade; '' ''; }
    server {
        listen $NGINX_LISTEN;
        server_name $HOSTNAME_PUB;
        client_max_body_size 21m;
$NG_ALLOW
        location / {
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
            proxy_set_header   X-Bantou-Proxy-Key "$PROXY_KEY";
            # MCP の認証用の page（docs/design/mcp-auth-relay.md）: 要求の行（form の id、query の code・state）を記録しない。他の設定は外側の location から継ぐ
            location /api/mcp-auth {
                access_log off;
                error_log  /dev/null crit;
                proxy_pass http://127.0.0.1:$PORT;
            }
        }
    }
}
NGX
  )
  chmod 600 "$NG_CONF.new"
  NGX_T="$("$NGINX_BIN" -t -c "$NG_CONF.new" -p "$NG/" 2>&1)" || { printf '%s\n' "$NGX_T" >&2; rm -f "$NG_CONF.new"; die "nginx -t が通らない（専用の conf）"; }
  mv "$NG_CONF.new" "$NG_CONF"
  say "nginx: 専用の conf を書いて nginx -t を通した（600）: $NG_CONF"
  mkdir -p "$R_UNIT_DIR"
  ( umask 077; cat >"$R_UNIT_DIR/bantou-web.service.new" <<UNIT
$R_MARK
[Unit]
Description=bantou web backend (rootless)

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
  cat >"$R_UNIT_DIR/bantou-web-nginx.service.new" <<UNIT
$R_MARK
[Unit]
Description=nginx relay for bantou-web (rootless, own conf)
After=bantou-web.service

[Service]
Type=simple
ExecStartPre=$NGINX_BIN -t -q -c $NG_CONF -p $NG/
ExecStart=$NGINX_BIN -c $NG_CONF -p $NG/
ExecReload=/bin/kill -HUP \$MAINPID
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
UNIT
  )
  mv "$R_UNIT_DIR/bantou-web.service.new" "$R_UNIT_DIR/bantou-web.service"
  mv "$R_UNIT_DIR/bantou-web-nginx.service.new" "$R_UNIT_DIR/bantou-web-nginx.service"
  systemctl --user daemon-reload
  quiet systemctl --user enable bantou-web bantou-web-nginx
  web_swap
  systemctl --user restart bantou-web
  wait_listen || { journalctl --user -u bantou-web -n 30 --no-pager >&2 || true; die "bantou-web が待ち受けない"; }
  systemctl --user restart bantou-web-nginx
  for _ in $(seq 1 50); do ss -tln "sport = :$NGINX_PORT" | grep -q LISTEN && break; sleep 0.2; done
  ss -tln "sport = :$NGINX_PORT" | grep -q LISTEN || { journalctl --user -u bantou-web-nginx -n 30 --no-pager >&2 || true; die "nginx が待ち受けない"; }
  web_commit
  TUNNEL_STATE="飛ばした（--no-tunnel）"
  [ "$TUNNEL" -eq 1 ] && { tunnel_stage; TUNNEL_STATE="bantou-web-cloudflared を起動した"; }
  # ---- 最後の確かめ ----
  rc=0
  for u in "${R_UNITS[@]}"; do
    [ "$u" = bantou-web-cloudflared ] && [ "$TUNNEL" -eq 0 ] && continue
    if systemctl --user is-active -q "$u"; then say "確かめ OK: $u が active"; else say "確かめ NG: $u が active でない"; rc=1; fi
  done
  for pl in "$PORT:127.0.0.1:$PORT" "$NGINX_PORT:$NGINX_LISTEN"; do
    pt="${pl%%:*}"; want="${pl#*:}"
    if ss -tlnH "sport = :$pt" | awk '{print $4}' | grep -qvxF "$want"; then say "確かめ NG: :$pt が $want 以外でも待ち受けている"; rc=1; else say "確かめ OK: $want だけで待ち受け"; fi
  done
  # nginx 経由の JWT 無し（鍵が届いていれば jwt_missing）。loopback でない bind は、allow に在る自分の address から
  ng_src=""; R_ROLLBACK=0; trap - INT TERM   # ここからは確かめ（NG でも戻さない）
  r_loop "$NGINX_BIND" && ng_src="$NGINX_BIND"
  my_addrs="$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -v '^$' || true)"
  if [ -z "$ng_src" ]; then for a in "${NGINX_ALLOW[@]}"; do printf '%s\n' "$my_addrs" | grep -qxF "$a" && { ng_src="$a"; break; }; done; fi
  if [ -n "$ng_src" ]; then
    h="$(curl -s -w '\n%{http_code}' --max-time 10 --interface "$ng_src" -H "Host: $HOSTNAME_PUB" "http://$NGINX_LISTEN/" || true)"
    case "$h" in *jwt_missing*) say "確かめ OK: nginx 経由で JWT 無しは ${h##*$'\n'} jwt_missing（共有鍵が届いている）" ;; *) say "確かめ NG: nginx 経由の / が ${h##*$'\n'}"; rc=1 ;; esac
  else say "確かめ 飛ばした: nginx 経由の jwt_missing（allow に在るこの host の address が無い）"; fi
  if ! r_loop "$NGINX_BIND"; then
    # 許していない接続元（この host の LAN の address で allow に無い物）から <bind>:<port> へ → 403
    deny_src=""
    if printf '%s\n' "${NGINX_ALLOW[@]}" | grep -q /; then say "確かめ 飛ばした: 許していない接続元から 403（--nginx-allow に CIDR が在り、この host の address が許されているか決めない）"
    else
      for a in $my_addrs; do r_loop "$a" && continue; printf '%s\n' "${NGINX_ALLOW[@]}" | grep -qxF "$a" || { deny_src="$a"; break; }; done
      if [ -z "$deny_src" ]; then say "確かめ 飛ばした: 許していない接続元から 403（この host の address が全部 allow に在る）"
      else
        h="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 --interface "$deny_src" -H "Host: $HOSTNAME_PUB" "http://$NGINX_LISTEN/" || true)"
        [ "$h" = 403 ] && say "確かめ OK: 許していない接続元 $deny_src から $NGINX_LISTEN は 403" || { say "確かめ NG: 許していない接続元 $deny_src から $NGINX_LISTEN が $h"; rc=1; }
      fi
    fi
  fi
  h="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:$PORT/api/health" || true)"
  [ "$h" = 403 ] && say "確かめ OK: web へ直接で鍵無しは 403" || { say "確かめ NG: web へ直接で鍵無しが $h"; rc=1; }
  if [ "$TUNNEL" -eq 1 ]; then
    ok_cf=n; for _ in $(seq 1 30); do journalctl --user -u bantou-web-cloudflared --since "$CF_SINCE" --no-pager 2>/dev/null | grep -q 'Registered tunnel connection' && { ok_cf=y; break; }; sleep 1; done
    [ "$ok_cf" = y ] && say "確かめ OK: tunnel が Cloudflare に繋がった" || { say "確かめ NG: tunnel が繋がらない（journalctl --user -u bantou-web-cloudflared を見る）"; rc=1; }
  else say "tunnel: $TUNNEL_STATE"; fi
  say "置き場: $RDIR（片付けは --rootless-uninstall）"
  exit $rc
fi

if [ "$USER_ONLY" -eq 1 ]; then
  # 試し: 手で起こして確かめ、止める（常駐させない）
  ss -tln "sport = :$PORT" | grep -q LISTEN && die "port $PORT が使用中"
  LOG="$BASE/web.log"
  web_swap
  "$NODE_BIN" "$BIN" --config "$CONFIG" >"$LOG" 2>&1 &
  WEB_PID=$!
  trap 'kill -TERM $WEB_PID 2>/dev/null || true; wait $WEB_PID 2>/dev/null || true' EXIT
  wait_listen || { cat "$LOG" >&2; die "起動しない"; }
  web_commit
  rc=0; check || rc=1
  # center への到達可否（守りの内側の情報なので、host の中の試しでは log を見る）
  sleep 2; say "log の頭:"; sed -n '1,20p' "$LOG" | grep -v -i 'token' || true
  exit $rc
fi

# ---- 6) nginx（root） ----
KEY_FILE="$NGINX_CONF_DIR/bantou-proxy-key.conf"
NGX_GROUP="$(ps -o group= -C nginx 2>/dev/null | sort -u | grep -v '^root$' | head -1 || true)"; NGX_GROUP="${NGX_GROUP:-www-data}"
# 既存の :80 の答えを控える（Host が IP の要求と、既存の site の server_name 宛て）。書いた後に同じか比べる
ngx_names() { nginx -T 2>/dev/null | awk '$1=="server_name"{for(i=2;i<=NF;i++){n=$i;sub(/;$/,"",n);print n}}' | grep -E '^[A-Za-z0-9][A-Za-z0-9.-]*$' | grep -vxF "$HOSTNAME_PUB" | sort -u | head -20 || true; }
ngx_probe() { # 標準出力に「Host 状態」の行
  local h
  for h in 127.0.0.1 $NGX_NAMES; do
    printf '%s %s\n' "$h" "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -H "Host: $h" http://127.0.0.1:80/ || true)"
  done
}
NGX_NAMES="$(ngx_names | tr '\n' ' ')"
NGX_BEFORE="$(ngx_probe)"
# 既存に listen 80 の default_server が無いと、:80 の既定は読み込みの順で最初の server になる。
# 新しい block は既存より後ろに読まれる名前（zz-）にして、既定を奪わない
if nginx -T 2>/dev/null | grep -Eq '^[[:space:]]*listen[[:space:]]+([^;]*:)?80([[:space:]][^;]*)?[[:space:]]default_server'; then
  say "nginx: 既存に :80 の default_server が在る（既定はそのまま）"
else
  say "nginx: 既存に :80 の default_server が無い。新しい block は既存より後ろに読まれる名前で置く"
fi
if [ -d "$NGINX_CONF_DIR/sites-available" ] && [ -d "$NGINX_CONF_DIR/sites-enabled" ]; then
  SITE="$NGINX_CONF_DIR/sites-available/zz-bantou-web"; LINK="$NGINX_CONF_DIR/sites-enabled/zz-bantou-web"
else
  SITE="$NGINX_CONF_DIR/conf.d/zz-bantou-web.conf"; LINK=""
fi
( umask 027; printf 'proxy_set_header X-Bantou-Proxy-Key "%s";\n' "$PROXY_KEY" >"$KEY_FILE.new" )
chown "root:$NGX_GROUP" "$KEY_FILE.new"; chmod 640 "$KEY_FILE.new"; mv "$KEY_FILE.new" "$KEY_FILE"
# 画面（/、/s/<name> など）も /api/ も全部 backend へ中継する（web-install.md 6 章）
cat >"$SITE.new" <<NGX
# bantou-web（setup-root.sh が書く。docs/ops/web-install.md 6 章）
map \$http_upgrade \$bantou_connection_upgrade { default upgrade; '' ''; }
server {
    listen 80;
    server_name $HOSTNAME_PUB;
    allow $RELAY_SRC;
    deny  all;
    client_max_body_size 21m;
    location / {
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
        # MCP の認証用の page（docs/design/mcp-auth-relay.md）: 要求の行（form の id、query の code・state）を記録しない。他の設定は外側の location から継ぐ
        location /api/mcp-auth {
            access_log off;
            error_log  /dev/null crit;
            proxy_pass http://127.0.0.1:$PORT;
        }
    }
}
NGX
chmod 644 "$SITE.new"
[ -f "$SITE" ] && cp -p "$SITE" "$SITE.bak"
# 旧い名前（zz- なし）の block が在れば外す（同じ server_name が 2 つにならない様に）
# 外した物は include されない所（sites-available の隠し名・.conf でない名前）へ退ける
OLD_SITE="" OLD_OFF=""
if [ -L "$NGINX_CONF_DIR/sites-enabled/bantou-web" ] || [ -e "$NGINX_CONF_DIR/sites-enabled/bantou-web" ]; then
  OLD_SITE="$NGINX_CONF_DIR/sites-enabled/bantou-web"; OLD_OFF="$NGINX_CONF_DIR/sites-available/.bantou-web.enabled.off"
elif [ -e "$NGINX_CONF_DIR/conf.d/bantou-web.conf" ]; then
  OLD_SITE="$NGINX_CONF_DIR/conf.d/bantou-web.conf"; OLD_OFF="$OLD_SITE.off"
fi
[ -n "$OLD_SITE" ] && mv "$OLD_SITE" "$OLD_OFF"
ngx_undo() {
  if [ -f "$SITE.bak" ]; then mv "$SITE.bak" "$SITE"; else rm -f "$SITE"; [ -n "$LINK" ] && rm -f "$LINK"; fi
  [ -n "$OLD_SITE" ] && mv "$OLD_OFF" "$OLD_SITE"
  return 0
}
mv "$SITE.new" "$SITE"
[ -n "$LINK" ] && ln -sfn "$SITE" "$LINK"
NGX_T="$(nginx -t 2>&1)" || { printf '%s\n' "$NGX_T" >&2; ngx_undo; die "nginx -t が通らない（戻した）"; }
quiet systemctl reload nginx
sleep 2
NGX_AFTER="$(ngx_probe)"
if [ "$NGX_BEFORE" != "$NGX_AFTER" ]; then
  printf 'setup: 前: %s\nsetup: 後: %s\n' "$NGX_BEFORE" "$NGX_AFTER" >&2
  ngx_undo; nginx -t >/dev/null 2>&1 && systemctl reload nginx || true
  die "既存の :80 の答えが変わった（戻した）。既存の site に listen 80 default_server を足すなどしてから流し直す"
fi
[ -n "$OLD_SITE" ] && rm -f "$OLD_OFF"
rm -f "$SITE.bak"
say "nginx: server block を入れて reload した（既存の :80 の答えは不変: $(printf '%s' "$NGX_AFTER" | tr '\n' ',')）"

# ---- 7) cloudflared（--tunnel。既定で有効） ----
TUNNEL_STATE="飛ばした（--no-tunnel）"
if [ "$TUNNEL" -eq 1 ]; then
  tunnel_stage
  TUNNEL_STATE="cloudflared-bantou-web を起動した"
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
if ! as_run systemctl --user is-active -q bantou-web 2>/dev/null && ss -tln "sport = :$PORT" | grep -q LISTEN; then die "port $PORT が他で使用中（--port で空きを選ぶ）"; fi
as_run systemctl --user daemon-reload
quiet as_run systemctl --user enable bantou-web
web_swap
as_run systemctl --user restart bantou-web
wait_listen || { as_run journalctl --user -u bantou-web -n 30 --no-pager >&2 || true; die "bantou-web が待ち受けない"; }
web_commit
say "Linger: $(loginctl show-user "$RUN_USER" -p Linger --value)"
rc=0; check || rc=1
# nginx 経由の / が backend から返るか（nginx が共有鍵を付け、JWT が無いので backend の 401 jwt_missing が正しい）
h="$(curl -s -w '\n%{http_code}' --max-time 10 -H "Host: $HOSTNAME_PUB" "http://127.0.0.1:80/" || true)"
case "$h" in *jwt_missing*) say "確かめ OK: nginx 経由の / が backend に届く（${h##*$'\n'} jwt_missing）" ;; *) say "確かめ NG: nginx 経由の / が backend の答えでない（${h##*$'\n'}）"; rc=1 ;; esac
if [ "$TUNNEL" -eq 1 ]; then
  ok_cf=n; for _ in $(seq 1 30); do journalctl -u cloudflared-bantou-web --since "$CF_SINCE" --no-pager 2>/dev/null | grep -q 'Registered tunnel connection' && { ok_cf=y; break; }; sleep 1; done
  [ "$ok_cf" = y ] && say "確かめ OK: tunnel が Cloudflare に繋がった" || { say "確かめ NG: tunnel が繋がらない（journalctl -u cloudflared-bantou-web を見る）"; rc=1; }
else say "tunnel: $TUNNEL_STATE"; fi
say "利用者が残りする事（1 つ）: ブラウザで https://$HOSTNAME_PUB/ を開き、Access の login → /api/me が email を返す事を見る（web-install.md 8 章）"
exit $rc
}
main "$@"
