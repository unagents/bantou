#!/usr/bin/env python3
"""実物の codex を偽の model で動かし、端末の byte と会話の記録を取る。

使い方: capture.py <空の作業 dir> [場面 ...]      取った物は <作業 dir>/raw/<場面>.json（生のまま。repo に入れない）

- CODEX_HOME・HOME・TMPDIR は作業 dir の中の新しい dir。利用者の ~/.codex と login には触らない。
- model は、この process が 127.0.0.1 の空き port で出す偽物。他の宛先は、閉じた port の proxy に向けて止める。
- 許可と sandbox は既定のまま（workspace-write / on-request）。共有の常駐 server にはつながない（--no-daemon）。
"""
import base64, fcntl, glob, json, os, pty, re, select, signal, struct, subprocess, sys, termios, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

W = os.path.realpath(sys.argv[1]) if len(sys.argv) > 1 else sys.exit(__doc__)

# --- 偽の model。発言の頭の語（T-…）で、返す物の列を選ぶ。道具の返りが 1 つ増えるたびに次へ進む ---------------------

V1, V2 = "multi_agent_v1", "collaboration"
say = lambda text, hold=0, used=1200: {"say": text, "hold": hold, "used": used}
call = lambda name, args, ns=None: {"call": name, "args": args, "ns": ns}
run_cmd = lambda cmd, **a: call("exec_command", {"cmd": cmd, **a})
REPLIES = {
    "T-plain": [say("plain answer")],
    "T-turn": [run_cmd("echo one"), say("turn answer")],
    "T-perm": [run_cmd("touch ../perm-file", sandbox_permissions="require_escalated", justification="May I?"), say("perm answer")],
    "T-ask": [call("request_user_input", {"questions": [{"id": "color", "header": "Color", "question": "Which color?", "options": [{"label": "Red", "description": "red"}, {"label": "Blue", "description": "blue"}]}]}), say("ask answer")],
    "T-plan": [say("<proposed_plan>\n# Plan\n- step one\n</proposed_plan>")],
    "T-long": [say("long answer", hold=15)],
    "T-short": [say("short answer", hold=3)],
    "T-429": [{"fail": 429, "type": "rate_limit_exceeded"}],
    "T-limit": [{"fail": 429, "type": "usage_limit_reached"}],
    "T-401": [{"fail": 401, "type": "invalid_api_key"}],
    "T-bg": [run_cmd("sleep 6; echo done", yield_time_ms=250), say("bg answer")],
    "T-fg": [run_cmd("sleep 8; echo done", yield_time_ms=20000), say("fg answer")],
    "T-spawn": [call("spawn_agent", {"message": "T-short child"}, V1), say("spawn answer")],
    "T-spawnbg": [call("spawn_agent", {"message": "T-bg child"}, V1), say("spawnbg answer")],
    "T-v2": [call("spawn_agent", {"task_name": "kid", "message": "T-long child"}, V2), call("interrupt_agent", {"target": "kid"}, V2), call("followup_task", {"target": "kid", "message": "T-short child"}, V2), say("v2 answer")],
    "T-full": [say("full answer", used=250000)],
}


class Model(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    count = 0

    def log_message(self, *a):
        pass

    def send(self, code, body):
        b = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        self.send(200, {"models": [], "data": []})

    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)) or b"{}")
        if not self.path.endswith("/responses"):
            return self.send(404, {"error": {"message": "not here"}})
        Model.count += 1
        k, items, word, at = Model.count, req.get("input") or [], "T-plain", 0
        for i, it in enumerate(items):
            # 別の agent への指示は agent_message（中身は encrypted_content）で来る
            if it.get("role") == "user" or it.get("type") == "agent_message":
                c = it.get("content")
                for text in [c] if isinstance(c, str) else [b.get("text") or b.get("encrypted_content") or "" for b in c or []]:
                    if text.strip().split(" ")[0] in REPLIES:
                        word, at = text.strip().split(" ")[0], i
        step = sum(1 for it in items[at:] if str(it.get("type", "")).endswith("call_output"))
        r = REPLIES[word][min(step, len(REPLIES[word]) - 1)]
        if "fail" in r:
            return self.send(r["fail"], {"error": {"type": r["type"], "code": r["type"], "message": "no", "plan_type": "plus", "resets_at": 1900000000}})
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.send_header("connection", "close")
        self.end_headers()
        self.close_connection = True

        def ev(t, **d):
            self.wfile.write(f"event: {t}\ndata: {json.dumps({'type': t, **d})}\n\n".encode())
            self.wfile.flush()

        try:
            ev("response.created", response={"id": f"resp_{k}"})
            time.sleep(0.3)
            if "say" in r:
                item = {"type": "message", "role": "assistant", "id": f"msg_{k}", "content": [{"type": "output_text", "text": r["say"]}]}
                ev("response.output_item.added", output_index=0, item={**item, "content": []})
                ev("response.output_text.delta", output_index=0, item_id=item["id"], content_index=0, delta=r["say"])
                end = time.time() + r["hold"]
                while time.time() < end:
                    time.sleep(0.5)
                    ev("response.in_progress", response={"id": f"resp_{k}"})
            else:
                item = {"type": "function_call", "id": f"fc_{k}", "call_id": f"call_{k}", "name": r["call"], "arguments": json.dumps(r["args"]), **({"namespace": r["ns"]} if r["ns"] else {})}
            ev("response.output_item.done", output_index=0, item=item)
            used = r.get("used", 1000)
            ev("response.completed", response={"id": f"resp_{k}", "usage": {"input_tokens": used, "input_tokens_details": {"cached_tokens": 100}, "output_tokens": 34, "output_tokens_details": {"reasoning_tokens": 0}, "total_tokens": used + 34}})
        except (BrokenPipeError, ConnectionResetError):
            pass  # 中断


# --- codex を pty で動かす --------------------------------------------------------------------------------------------

PORT = 0
DONE, BLOCKED, WORKING, IDLE = (rf"7501;state={s}" for s in ("(done|error)", "blocked", "working", "idle"))
ANSWERS = ((b"\x1b[6n", b"\x1b[1;1R"), (b"\x1b[c", b"\x1b[?62c"), (b"\x1b]10;?", b"\x1b]10;rgb:ffff/ffff/ffff\x1b\\"), (b"\x1b]11;?", b"\x1b]11;rgb:0000/0000/0000\x1b\\"))


def environment(scene):
    """codex はこの env でだけ動かす（`codex --version` も、CODEX_HOME に一時の file を作る）。"""
    home, cwd, user, tmp = (f"{W}/{d}/{scene}" for d in ("home", "work", "user", "tmp"))
    for d in (home, cwd, user, tmp):
        os.makedirs(d, exist_ok=True)
    env = {"PATH": os.environ["PATH"], "HOME": user, "CODEX_HOME": home, "TMPDIR": tmp, "TERM": "xterm-256color", "LANG": "en_US.UTF-8", "SHELL": "/bin/bash", "FAKE_KEY": "x", "NO_PROXY": "127.0.0.1,localhost"}
    env.update({k: "http://127.0.0.1:9" for k in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY")})
    return env, cwd


def codex(scene, args, steps, provider=True, update=False):
    """steps: ("until", 正規表現) / ("wait", 秒) / ("key", 文字) / ("say", 文 = 貼り付けて Enter)。返り値 = 端末の byte の列と、操作の列。"""
    env, cwd = environment(scene)
    conf = ['tui.terminal_title=["run-state","thread-id"]', "analytics.enabled=false", f"check_for_update_on_startup={'true' if update else 'false'}"]
    if provider:
        conf += ['model="fake-model"', 'model_provider="fake"', f'model_providers.fake={{name="fake",base_url="http://127.0.0.1:{PORT}/v1",env_key="FAKE_KEY",wire_api="responses",request_max_retries=0,stream_max_retries=0}}']
    head = args[:2] if args[:1] == ["resume"] else []
    argv = ["codex", *head, "--no-daemon", "-s", "workspace-write", "-a", "on-request", *(x for c in conf for x in ("-c", c)), *args[len(head):]]
    launched = time.time()
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(cwd)
        os.execvpe("codex", argv, env)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
    tty, marks, seen = [], [], b""

    def pump(sec, until=None):
        nonlocal seen
        end, start = time.time() + sec, len(seen)
        while time.time() < end:
            if select.select([fd], [], [], 0.05)[0]:
                try:
                    d = os.read(fd, 65536)
                except OSError:
                    return False
                if not d:
                    return False
                seen += d
                tty.append([time.time(), base64.b64encode(d).decode()])
                for q, a in ANSWERS:
                    if q in d:
                        os.write(fd, a)
            if until and re.search(until.encode(), seen[start:]):
                return True
        return until is None

    for op, arg in steps:
        marks.append([time.time(), f"{op} {arg}"])
        if op == "wait":
            pump(arg)
        elif op == "until":
            assert pump(30, arg), f"{scene}: {arg} が出ない"
        else:
            os.write(fd, arg.encode() if op == "key" else b"\x1b[200~" + arg.encode() + b"\x1b[201~")
            if op == "say":
                pump(0.3)
                os.write(fd, b"\r")
    os.close(fd)  # pty を閉じて終わらせる（裏の command も一緒に止まる）
    for _ in range(50):
        if os.waitpid(pid, os.WNOHANG)[0]:
            break
        time.sleep(0.1)
    else:
        os.kill(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
    return {"launched": launched, "tty": tty, "marks": marks}


def rollouts(scene):
    return sorted(glob.glob(f"{W}/home/{scene}/sessions/*/*/*/*.jsonl"))


def save(scene, run):
    files = [{"path": os.path.relpath(f, f"{W}/home/{scene}/sessions"), "lines": open(f).read().splitlines()} for f in rollouts(scene)]
    os.makedirs(f"{W}/raw", exist_ok=True)
    version = subprocess.run(["codex", "--version"], capture_output=True, text=True, env=environment(scene)[0]).stdout.strip()
    json.dump({"codex": version, "scene": scene, **run, "files": files}, open(f"{W}/raw/{scene}.json", "w"))


p = lambda word, *steps: (["--", f"{word} go"], list(steps))
wait = lambda s: ("wait", s)
then = lambda text, s=4: (("say", text), wait(s))
SCENES = {
    "turn": p("T-turn", ("until", DONE), wait(1), ("key", "x"), wait(1), ("key", "\x7f"), *then("T-plain again")),
    "permission-allow": p("T-perm", ("until", BLOCKED), wait(1.5), ("key", "y"), ("until", DONE), wait(1)),
    "permission-deny": p("T-perm", ("until", BLOCKED), wait(1.5), ("key", "\x1b"), wait(2), *then("T-plain after")),
    "question": ([], [("until", IDLE), wait(1), *then("/plan", 1), ("say", "T-ask go"), ("until", BLOCKED), wait(1.5), ("key", "\r"), ("until", DONE), wait(1)]),
    "plan": ([], [("until", IDLE), wait(1), *then("/plan", 1), ("say", "T-plan go"), ("until", DONE), wait(1.5), *then("T-plain hello")]),
    "interrupt": p("T-long", ("until", WORKING), wait(3), ("key", "\x1b"), wait(2)),
    "error-429": p("T-429", ("until", DONE), wait(1), ("key", "x"), wait(1)),
    "error-401": p("T-401", ("until", DONE), wait(1)),
    "error-limit": p("T-limit", ("until", DONE), wait(1)),
    "background": p("T-bg", ("until", DONE), wait(8), *then("T-plain next")),
    "background-interrupt": p("T-fg", ("until", WORKING), wait(3), ("key", "\x1b"), wait(8), *then("T-plain next")),
    "background-compact": p("T-bg", ("until", DONE), wait(0.5), *then("/compact", 8)),
    "subagent": p("T-spawn", ("until", DONE), wait(5), *then("T-plain next")),
    "subagent-background": p("T-spawnbg", ("until", DONE), wait(9)),
    "subagent-v2": (["--enable", "multi_agent_v2", "--", "T-v2 go"], [("until", DONE), wait(7)]),
    "subagent-view": p("T-spawn", ("until", DONE), wait(0.5), ("key", "\x1b[1;3C"), wait(6), ("key", "\x1b[1;3D"), wait(2)),
    "compact": p("T-full", ("until", DONE), wait(1), *then("/compact"), *then("T-plain again")),
    "compact-auto": p("T-full", ("until", DONE), wait(1), *then("T-plain again", 5)),
    "new": p("T-plain", ("until", DONE), wait(1), *then("/new", 2), *then("T-turn second")),
    "new-background": p("T-bg", ("until", DONE), wait(0.5), *then("/new", 8), *then("T-plain second")),
    "rewind": p("T-plain", ("until", DONE), wait(1), *then("T-plain two", 3), ("key", "\x1b"), wait(0.6), ("key", "\x1b"), wait(1), ("key", "\r"), wait(2), ("key", " edited"), wait(0.3), ("key", "\r"), wait(4)),
    "queue": p("T-long", ("until", WORKING), wait(2), ("say", "T-short steer"), wait(1.5), ("key", "\x1b[200~T-plain queued\x1b[201~"), wait(0.3), ("key", "\t"), wait(6)),
    "shell": p("T-plain", ("until", DONE), wait(1), ("key", "!"), wait(0.3), *then("sleep 1; echo hi")),
    "quit": p("T-plain", ("until", DONE), wait(1), *then("/quit", 2)),
}


def trust(s):
    subprocess.run(["git", "init", "-q", f"{W}/work/{s}"], check=True)
    return codex(s, ["--", "T-plain go"], [("until", "startup/trust"), wait(1.5), ("key", "\r"), ("until", DONE), wait(1)])


def update(s):
    os.makedirs(f"{W}/home/{s}")
    json.dump({"latest_version": "0.999.0", "last_checked_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}, open(f"{W}/home/{s}/version.json", "w"))
    return codex(s, [], [("until", "startup/update"), wait(1.5), ("key", "\x1b"), ("until", IDLE), wait(1)], update=True)  # Esc = 今はしない


def resume(s):
    codex(s, ["--", "T-bg go"], [("until", DONE), wait(1)])
    return codex(s, ["resume", os.path.basename(rollouts(s)[0])[28:64], "--", "T-plain again"], [("until", DONE), wait(1)])


def switch(s):
    codex(s, ["--", "T-plain first"], [("until", DONE), wait(0.5)])
    first = os.path.basename(rollouts(s)[0])[28:64]
    time.sleep(3)
    return codex(s, ["--", "T-plain second"], [("until", DONE), wait(1), *then(f"/resume {first}", 3), *then("T-turn back", 5)])


SPECIAL = {"trust": trust, "update": update, "resume": resume, "switch": switch, "no-login": lambda s: codex(s, ["--", "T-plain go"], [wait(5)], provider=False)}

if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", 0), Model)
    server.daemon_threads = True
    PORT = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    failed = 0
    for scene in sys.argv[2:] or [*SCENES, *SPECIAL]:
        if os.path.exists(f"{W}/home/{scene}"):
            sys.exit(f"{scene}: 前に取った物が在る。空の作業 dir で取る")
        try:
            save(scene, SPECIAL[scene](scene) if scene in SPECIAL else codex(scene, *SCENES[scene]))
            print("ok", scene, flush=True)
        except AssertionError as e:
            failed += 1
            print("NG", e, flush=True)
    sys.exit(1 if failed else 0)
