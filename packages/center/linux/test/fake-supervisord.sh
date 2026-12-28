#!/bin/bash
# Stand-in for the Go supervisord in update-center-linux.test.mjs. Lives at <world>/bin/supervisord.
#   <world>/sv     state of the program "center" (Running, Stopped, Exited)
#   <world>/trace  one line per call: the arguments
# start: a bantou-center that contains the word "bad" exits at once (Exited); any other comes up (Running).
W="$(cd "$(dirname "$0")/.." && pwd -P)"
echo "$*" >>"$W/trace"
[ "${1:-}" = ctl ] && [ "${2:-}" = -c ] && [ -r "${3:-}" ] || exit 2
shift 3
case "${1:-}" in
  status) printf 'center                           %s   pid 4242, uptime 0:00:01\n' "$(cat "$W/sv")" ;;
  stop)
    echo Stopped >"$W/sv"
    echo "center: stopped"
    ;;
  start)
    if grep -q bad "$W/bin/bantou-center"; then
      echo Exited >"$W/sv"
    else
      # <world>/refuse holds a count: that many starts of a good binary are refused the way the Go supervisord
      # refuses a start right after a stop (message on stdout, exit 0, state unchanged).
      n="$(cat "$W/refuse" 2>/dev/null || echo 0)"
      if [ "${n:-0}" -gt 0 ]; then
        echo $((n - 1)) >"$W/refuse"
        echo "Fail to start program center with error:30: Fail to start process center"
        exit 0
      fi
      echo Running >"$W/sv"
    fi
    echo "center: started"
    ;;
  *) exit 2 ;;
esac
