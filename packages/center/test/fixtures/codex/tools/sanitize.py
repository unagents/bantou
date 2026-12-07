#!/usr/bin/env python3
"""capture.py が取った物から、repo に置ける材料を作る。

使い方: sanitize.py <作業 dir>/raw <出力 dir>

残すのは、決めた項目（KEEP）の値・数・真偽・この tool の中で作った文（発言と偽の応答）だけ。他の文字列は "<removed>" にする。
- id（UUID）: 作り物の UUID。順番と、中に入っている時刻の間隔は保つ。
- 時刻: 2026-01-02T03:04:05Z を起点に、間隔を保ってずらす。
- 裏の command の番号: 1001 からの連番。
- codex の内蔵の指示・環境の情報・path・道具の引数と出力・設定: 消す（道具の出力は、裏で動いている事を示す 1 行だけ残す）。
- 端末の byte: 画面の文字は、続きごとに 1 文字（x、ASCII 以外を含めば ・）。escape の列と、届いた区切りは残す。OSC は、題名と 7501 だけ中身を残す。
書いた後に、残ってはいけない物が無いかを確かめ、在れば file を消して失敗にする。
"""
import base64, getpass, glob, json, os, re, socket, sys
from datetime import datetime, timezone

BASE = 1767323045000  # 2026-01-02T03:04:05Z
REMOVED = "<removed>"
KEEP = {"type", "kind", "status", "name", "namespace", "tool", "reason", "role", "source", "history_mode", "thread_source", "multi_agent_version", "collaboration_mode_kind", "codex_error_info", "cli_version", "model", "limit_id", "turn_trigger", "call_id", "agent_path"}
EMPTY = {"base_instructions", "internal_chat_message_metadata_passthrough", "metadata", "thread_settings", "permission_profile", "sandbox_policy", "file_system_sandbox_policy", "replacement_history", "runtime_workspace_roots", "parsed_cmd", "collaboration_mode", "truncation_policy", "guardian_history", "replacement_history_ids"}
OWN = re.compile(r"^(T-[\w-]+( \w+)+|(plain|turn|perm|ask|long|short|bg|fg|spawn|spawnbg|v2|full) answer|Implement the plan\.|<proposed_plan>\n# Plan\n- step one\n</proposed_plan>|# Plan\n- step one\n?|/root(/kid)?|(call|fc|msg|resp)_\d+)$")
UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
PREFIX = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{5}(?=\.\.\.)")
STAMP = re.compile(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$")
FILE_STAMP = re.compile(r"rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-")
RUNNING = re.compile(r"Process running with session ID (\d+)")
iso = lambda ms: datetime.fromtimestamp(ms / 1000, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + f"{int(ms) % 1000:03d}Z"
parse = lambda s: round(datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp() * 1000)


class Scene:
    def __init__(self, raw):
        self.raw, self.ids, self.pids = raw, {}, {}
        self.zero = min([round(raw["launched"] * 1000)] + [parse(json.loads(l)["timestamp"]) for f in raw["files"] for l in f["lines"]])
        for f in raw["files"]:  # 題名には先頭しか出ないので、会話の id を先に決める
            for u in UUID.findall(f["path"]):
                self.id(u)

    def time(self, ms):
        return BASE + round(ms) - self.zero

    def id(self, u):
        if u not in self.ids:
            n = len(self.ids) + 1
            ms = self.time(int(u[:8] + u[9:13], 16)) if u[14] == "7" else BASE
            self.ids[u] = f"{ms:012x}"[:8] + "-" + f"{ms:012x}"[8:] + f"-7{n:03x}-8000-{n:05x}0000000"
        return self.ids[u]

    def pid(self, p):
        return self.pids.setdefault(str(p), str(1001 + len(self.pids)))

    def prefix(self, p):
        for u, fake in self.ids.items():
            if u.startswith(p):
                return fake[:29]
        return self.id(p + "0000000")[:29]  # 記録の無い会話

    def text(self, key, s):
        if STAMP.match(s):
            return iso(self.time(parse(s)))
        if key == "process_id":
            return self.pid(s)
        if key == "output" and RUNNING.search(s):
            return f"Process running with session ID {self.pid(RUNNING.search(s)[1])}"
        if UUID.search(s) and re.fullmatch(r"([a-z-]+[_-])?" + UUID.pattern, s):
            return UUID.sub(lambda m: self.id(m[0]), s)
        return s if key in KEEP or OWN.match(s) else REMOVED

    def value(self, key, v):
        if isinstance(v, str):
            return self.text(key, v)
        if key in EMPTY:
            return type(v)() if v is not None else None
        if isinstance(v, list):
            return [self.value(key, x) for x in v]
        if isinstance(v, dict):
            if key == "state":  # world_state: 裏の command の一覧だけを残す
                return {k: self.value(k, x) for k, x in v.items() if k == "command_sessions"}
            if key == "sessions":
                return {self.pid(k): self.value(None, x) for k, x in v.items()}
            return {UUID.sub(lambda m: self.id(m[0]), k): self.value(k, x) for k, x in v.items()}
        if key == "session_id":
            return int(self.pid(v))
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            if v > 1.7e12:
                return self.time(v)
            if v > 1.7e9 and key != "resets_at":
                return self.time(v * 1000) // 1000
        return v

    def path(self, p):
        name = os.path.basename(p)
        order = self.raw["files"].index(next(f for f in self.raw["files"] if f["path"] == p))
        fake = FILE_STAMP.sub(f"rollout-2026-01-02T03-04-{5 + order:02d}-", name)
        return "2026/01/02/" + UUID.sub(lambda m: self.id(m[0]), fake)

    def osc(self, body):
        code, _, rest = body.partition(";")
        if code in ("0", "2"):
            m = PREFIX.search(rest)
            state = rest.split(" | ")[0] if rest.split(" | ")[0] in ("Ready", "Starting", "Working", "") else REMOVED
            return f"{code};{state} | {self.prefix(m[0])}..." if m else f"{code};{state}"
        return body if code == "7501" or rest == "?" else f"{code};x"

    def tty(self):
        chunks = [(t, base64.b64decode(b)) for t, b in self.raw["tty"]]
        data = b"".join(b for _, b in chunks)
        token = re.compile(rb"\x1b\](?P<osc>[^\x07\x1b]*)(?P<end>\x07|\x1b\\)|(?P<str>\x1b[P_^X])[^\x1b]*\x1b\\|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[ -/]*[0-~]|[\x00-\x1a\x1c-\x1f\x7f]|(?P<text>[^\x00-\x1f\x7f]+)|\x1b", re.S)
        out, at = bytearray(), [0] * (len(data) + 1)
        for m in token.finditer(data):
            if m["osc"] is not None:
                new = b"\x1b]" + self.osc(m["osc"].decode("utf8", "replace")).encode() + m["end"]
            elif m["str"]:
                new = m["str"] + b"x\x1b\\"
            elif m["text"]:
                new = b"x" if m["text"].isascii() else "・".encode()
            else:
                new = m[0]
            for i in range(m.start(), m.end()):
                at[i] = len(out) + min(i - m.start(), len(new))
            out += new
        at[len(data)] = len(out)
        rows, pos = [], 0
        for t, b in chunks:
            piece = bytes(out[at[pos] : at[pos + len(b)]])
            pos += len(b)
            if piece:
                rows.append([self.time(t * 1000), piece.decode("latin-1")])
        return rows

    def build(self):
        files = [{"path": self.path(f["path"]), "lines": [self.value(None, json.loads(l)) for l in f["lines"]]} for f in self.raw["files"]]
        marks = [[self.time(t * 1000), UUID.sub(lambda m: self.id(m[0]), m)] for t, m in self.raw["marks"]]
        return {"codex": self.raw["codex"], "scene": self.raw["scene"], "launchedAt": self.time(self.raw["launched"] * 1000), "marks": marks, "files": files, "tty": self.tty()}


def dump(s):
    j = lambda v: json.dumps(v, ensure_ascii=True, separators=(",", ":"))
    rows = lambda vs: "[\n" + ",\n".join(j(v) for v in vs) + "\n]"
    files = ",\n".join(f'{{"path":{j(f["path"])},"lines":{rows(f["lines"])}}}' for f in s["files"])
    return f'{{"codex":{j(s["codex"])},"scene":{j(s["scene"])},"launchedAt":{s["launchedAt"]},\n"marks":{rows(s["marks"])},\n"files":[{files}],\n"tty":{rows(s["tty"])}}}\n'


def leaks(text, scene):
    """残ってはいけない物。"""
    bad = [getpass.getuser(), socket.gethostname().split(".")[0], "/Users", "/private", "/home/", "/tmp", "/var/", "127.0.0.1", "localhost", "http://", "https://", "You are", "Codex CLI", "SKILL", "sandbox_mode", "environment_context", "<cwd", "/bin/"]
    return [b for b in bad if b.lower() in text.lower()] + [u for u in scene.ids if u in text] + [u[:29] for u in scene.ids if u[:29] in text]


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    os.makedirs(sys.argv[2], exist_ok=True)
    failed = False
    for f in sorted(glob.glob(f"{sys.argv[1]}/*.json")):
        scene = Scene(json.load(open(f)))
        text = dump(scene.build())
        found = leaks(text, scene)
        out = os.path.join(sys.argv[2], os.path.basename(f))
        if found:
            failed = True
            print("NG", os.path.basename(f), found)
            if os.path.exists(out):
                os.remove(out)
            continue
        open(out, "w").write(text)
        print("ok", os.path.basename(f), len(text))
    sys.exit(1 if failed else 0)
