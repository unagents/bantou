#!/bin/bash
# The commands scripts/update-center.sh runs, as stand-ins over a world made of files (see update-center-world.mjs, which
# links this file as launchctl, codesign, ... into <world>/bin). Nothing here reaches launchd, the network or a real app.
#   set/<name>   how a command behaves (see each command)
#   job          "<state>|<pid>" of the launchd job; no file = not loaded
#   procs        one process per line: pid ppid inode exe comm. Made-up pids are over 900000 (macOS ends at 99999)
#   listener     pid of the process that listens on the port
#   trace        one line per call: the state status.json held, the command, its arguments
CMD="${0##*/}"
W="$(cd "$(dirname "$0")/.." && pwd -P)"
OPEN_ENV="${XPC_SERVICE_NAME-unset}"
PATH=/usr/bin:/bin:/usr/sbin:/sbin
export LC_ALL=C
. "$W/vars" # LABEL PORT CONFIG TOKEN UPDATE SCRIPT

state="$(sed -n 's/.*"state":"\([a-z_]*\)".*/\1/p' "$UPDATE/status.json" 2>/dev/null)"
printf '%s|%s|%s\n' "${state:-none}" "$CMD" "$*" >>"$W/trace"

setting() { cat "$W/set/$1" 2>/dev/null; }
# set/slow: "<state> <command> <seconds>", one per line: the command takes that long in that state
while read -r s c sec; do
  if [ "$s $c" = "$state $CMD" ]; then sleep "$sec"; fi
done < <(setting slow)
version_of() { /usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$1/Contents/Info.plist" 2>/dev/null; }
app_log() { printf '[1700000000] %s\n' "$1" >>"$(dirname "$CONFIG")/center-app.log"; }
procs() {
  [ -f "$W/procs" ] || return 0
  while read -r pid ppid inode exe comm; do
    if [ "$pid" -gt 900000 ] || kill -0 "$pid" 2>/dev/null; then echo "$pid $ppid $inode $exe $comm"; fi
  done <"$W/procs"
}
drop_procs() { # <name of the executable>
  procs | awk -v n="/$1" '{ if (substr($4, length($4)-length(n)+1) != n) print }' >"$W/procs.new"
  mv "$W/procs.new" "$W/procs"
}
after() { local prev=""; for a in "$@"; do if [ "$prev" = "$WANT" ]; then echo "$a"; return; fi; prev="$a"; done; }
last() { local a=""; for a in "$@"; do :; done; echo "$a"; }

# start_app <app>: what the app does when it is opened. set/start.<version> = what goes wrong.
start_app() {
  local v kind n app center lppid=0 ai ci
  v="$(version_of "$1")"
  kind="$(setting "start.$v")"
  n=$(($(cat "$W/starts" 2>/dev/null || echo 0) + 1))
  echo "$n" >"$W/starts"
  app=$((900000 + n * 10))
  center=$((app + 1))
  app_log "start"
  app_log "launchd に job が無い。登録を外して載せ直す"
  case "$kind" in
    nothing) return ;;
    spawn-failed)
      echo "spawn scheduled|" >"$W/job"
      return
      ;;
    late) setting late-looks >"$W/late" || echo 4 >"$W/late" ;; # the first spawns fail, the app registers again
    other-version) /usr/libexec/PlistBuddy -c 'Set CFBundleShortVersionString 9.9.9' "$1/Contents/Info.plist" ;;
  esac
  echo "running|$app" >"$W/job"
  lppid="$app"
  ai="$(stat -f %i "$1/Contents/MacOS/bantou-center-app")"
  ci="$(stat -f %i "$1/Contents/MacOS/bantou-center")"
  case "$kind" in
    not-child) lppid=1 ;;
    other-center) ci=1 ;;
    other-app) ai=1 ;;
  esac
  # launchd starts the app by a relative path, the app starts the center by its absolute path
  echo "$app 1 $ai $1/Contents/MacOS/bantou-center-app Contents/MacOS/bantou-center-app" >>"$W/procs"
  echo "$center $lppid $ci $1/Contents/MacOS/bantou-center $1/Contents/MacOS/bantou-center" >>"$W/procs"
  [ "$kind" = no-listener ] || echo "$center" >"$W/listener"
  [ "$kind" = no-handoff ] || app_log "launchd の instance が動いている。任せて終わる"
  case "$kind" in
    open-access | no-bearer | token-refused) echo "$kind" >"$W/answer" ;;
    *) rm -f "$W/answer" ;;
  esac
  case "$(setting messenger)" in
    "") app_log "messenger 接続: name=test peer=test" ;;
    fails) app_log "messenger に繋げない: EHOSTUNREACH" ;;
  esac
}

case "$CMD" in
  start-world) start_app "$1" ;; # not a command of the script: the center that runs before the update
  launchctl)
    if [ "$2" != "gui/$(id -u)/$LABEL" ]; then
      echo "unexpected target: $2" >>"$W/unexpected"
      exit 99
    fi
    case "$1" in
      print)
        [ -f "$W/job" ] || exit 113
        IFS='|' read -r st pid <"$W/job"
        if [ -f "$W/late" ]; then
          n="$(cat "$W/late")"
          if [ "$n" -gt 0 ]; then
            echo $((n - 1)) >"$W/late"
            st="spawn scheduled"
            pid=""
          fi
        fi
        printf '%s = {\n\tactive count = 1\n\tstate = %s\n' "$2" "$st"
        [ -n "$pid" ] && printf '\tpid = %s\n' "$pid"
        printf '\tlast exit code = 78\n\tendpoints = {\n\t\tstate = active\n\t\tpid = 1\n\t}\n\tjob state = %s\n}\n' "$st"
        ;;
      bootout)
        # set/bootout: stuck (nothing stops), app-left / center-left (the process of set/left-pid stays), port-taken, desktop-starts
        kind="$(setting bootout)"
        rm -f "$W/set/bootout"
        [ "$kind" = stuck ] && exit 5
        rm -f "$W/job" "$W/listener" "$W/late"
        drop_procs bantou-center-app
        drop_procs bantou-center
        app="$(cat "$W/app")"
        left="$(setting left-pid)"
        case "$kind" in
          app-left) echo "$left 1 5 $app/Contents/MacOS/bantou-center-app Contents/MacOS/bantou-center-app" >>"$W/procs" ;;
          center-left) echo "$left 1 5 $app/Contents/MacOS/bantou-center $app/Contents/MacOS/bantou-center" >>"$W/procs" ;;
          port-taken)
            echo "900901 1 5 /opt/other/server /opt/other/server" >>"$W/procs"
            echo 900901 >"$W/listener"
            ;;
          desktop-starts) echo "900902 1 5 $(dirname "$app")/bantou.app/Contents/MacOS/bantou-center x/bantou-center" >>"$W/procs" ;;
        esac
        ;;
      *)
        echo "unexpected: launchctl $*" >>"$W/unexpected"
        exit 64
        ;;
    esac
    ;;
  open)
    echo "$OPEN_ENV" >>"$W/open-env"
    [ "$(setting open-fails)" = "$(version_of "$1")" ] && exit 1
    if [ -f "$W/set/overwrite-script" ]; then yes 'echo overwritten >>"$LOG"; exit 77' | head -2000 >"$SCRIPT"; fi
    start_app "$1"
    ;;
  ps)
    case "$1 $2" in
      "-axo pid=,comm=") procs | while read -r pid _ _ _ comm; do echo "$pid $comm"; done ;;
      "-o ppid=") procs | awk -v p="$4" '$1==p {print "  " $2}' ;;
      *)
        echo "unexpected: ps $*" >>"$W/unexpected"
        exit 64
        ;;
    esac
    ;;
  lsof)
    case "$*" in
      *"-iTCP:$PORT -sTCP:LISTEN -t") cat "$W/listener" 2>/dev/null ;;
      *"-d txt -F"*)
        WANT=-p
        procs | awk -v p="$(after "$@")" -v f="$(last "$@")" '$1==p {print "p" $1; print "ftxt"; if (f=="-Fi") print "i" $3; else print "n" $4; print "ftxt"; print (f=="-Fi") ? "i2" : "n/usr/lib/dyld"}'
        ;;
      *) echo "unexpected: lsof $*" >>"$W/unexpected" ;;
    esac
    ;;
  curl)
    url="$(last "$@")"
    case "$url" in
      https://github.com/*)
        echo "$$" >"$W/curl-started"
        while [ -f "$W/set/curl-hold" ]; do sleep 0.1; done
        [ -f "$W/set/curl-fails" ] && exit 22
        WANT=-o
        cp "$W/release.dmg" "$(after "$@")"
        ;;
      "http://127.0.0.1:$PORT/graphql")
        [ -f "$W/listener" ] || exit 7
        answer="$(cat "$W/answer" 2>/dev/null)"
        case "$*" in
          *"-H @-"*)
            IFS= read -r header
            if [ "$header" = "Authorization: Bearer $TOKEN" ] && [ "$answer" != token-refused ]; then printf 200; else printf 401; fi
            ;;
          *)
            if [ "$answer" = open-access ]; then
              printf 'HTTP/1.1 200 OK\r\n\r\n'
            else
              printf 'HTTP/1.1 401 Unauthorized\r\n'
              [ "$answer" = no-bearer ] || printf 'WWW-Authenticate: Bearer realm="x"\r\n'
              printf '\r\n'
            fi
            ;;
        esac
        ;;
      *)
        echo "unexpected: curl $url" >>"$W/unexpected"
        exit 64
        ;;
    esac
    ;;
  hdiutil)
    case "$1" in
      attach)
        [ -f "$W/set/attach-fails" ] && exit 1
        WANT=-mountpoint
        m="$(after "$@")"
        cp -R "$W/release/." "$m/"
        echo "/dev/disk99s1 on $m (hfs, local, nodev, nosuid, $([ -f "$W/set/mounted-writable" ] || echo 'read-only, ')noowners)" >>"$W/mounts"
        ;;
      detach)
        m="$(last "$@")"
        [ -f "$W/set/detach-fails" ] && exit 16
        rm -rf "$m"
        mkdir "$m"
        grep -vF " on $m (" "$W/mounts" >"$W/mounts.new"
        mv "$W/mounts.new" "$W/mounts"
        ;;
    esac
    ;;
  mount) cat "$W/mounts" 2>/dev/null ;;
  codesign)
    # Contents/signature of the app: "<valid|broken>|<authority>|<identifier>"
    app="$(last "$@")"
    IFS='|' read -r ok authority identifier <"$app/Contents/signature" || exit 1
    case "$1" in
      --verify) [ "$*" = "--verify --deep --strict $app" ] && [ "$ok" = valid ] ;;
      -dv) printf 'Executable=%s\nIdentifier=%s\nAuthority=%s\n' "$app" "$identifier" "$authority" >&2 ;;
    esac
    ;;
  ditto)
    case "$(setting ditto)" in
      fails) exit 1 ;;
      steals-lock) printf '1\nsomeone else\n' >"$UPDATE/lock" ;;
    esac
    cp -R "$1" "$2"
    case "$(setting ditto)" in
      breaks-signature) echo "broken|x|x" >"$2/Contents/signature" ;;
      breaks-version) /usr/libexec/PlistBuddy -c 'Set CFBundleShortVersionString 9.9.9' "$2/Contents/Info.plist" ;;
    esac
    ;;
  xattr) if [ "$1" = -r ] && [ -f "$W/set/quarantine-stays" ]; then echo "$2: com.apple.quarantine"; fi ;;
  df) printf 'Filesystem 1M-blocks Used Available Capacity iused ifree %%iused Mounted on\n/dev/disk3s5 900000 1 %s 1%% 1 1 0%% /\n' "$(setting free-mb || echo 100000)" ;;
  mv)
    # set/mv-fails: patterns of "<from> -> <to>", one per line
    if [ -f "$W/set/mv-fails" ]; then
      while read -r pat; do
        # shellcheck disable=SC2254
        case "$1 -> $2" in $pat) exit 1 ;; esac
      done <"$W/set/mv-fails"
    fi
    mv "$@"
    [ -f "$W/set/mv-breaks-signature" ] && case "$1" in */stage/*) echo "broken|x|x" >"$2/Contents/signature" ;; esac
    exit 0
    ;;
  log) # a successful update has these lines too
    echo "2026-01-01 00:00:00 launchd[1] [gui/501/$LABEL (bantou-center) [1]:] Service could not initialize: copy_bundle_path(X, 501, 0), error 0x6f"
    echo "2026-01-01 00:00:00 kernel AMFI: Launch Constraint Violation (enforcing) bantou-center-app"
    ;;
  sleep) sleep 0.1 ;;
  *)
    echo "unexpected: $CMD $*" >>"$W/unexpected"
    exit 64
    ;;
esac
