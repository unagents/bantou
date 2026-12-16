/** 一時チャットの Read・Grep・Glob・LS・NotebookRead の path 判定と WebFetch の url 判定（純関数・例外を投げない）。 */
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { isSecretPath } from "./bash-policy.js";

export type PathVerdict = { decision: "allow" | "deny" | "ask"; reason: string };
export interface PathPolicyOptions {
  /** center の state dir（token・鍵・会話の記録）。中は deny。 */
  stateDir?: string;
  /** 相対 path の基準 */
  cwd?: string;
}
const ok: PathVerdict = { decision: "allow", reason: "読む・調べる道具" };
const GLOB_CHARS = /[*?[\]{}]/;

/** 在る所まで realpath で symlink を解いて残りをつなぐ。 */
function real(p: string): string {
  let head = p;
  const tail: string[] = [];
  for (let i = 0; i < 64 && !existsSync(head); i++) {
    const up = dirname(head);
    if (up === head) break;
    tail.unshift(head.slice(up.length).replace(/^[\\/]+/, ""));
    head = up;
  }
  let r = head;
  try {
    r = realpathSync(head);
  } catch {
    /* そのまま */
  }
  return tail.length ? join(r, ...tail) : r;
}
const inside = (p: string, dir: string): boolean => p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep);

export function checkPath(raw: string, o: PathPolicyOptions): PathVerdict {
  return checkOne(raw, o);
}
/** /proc の中で、環境・memory・address を読む物（environ・mem・maps・smaps）。glob は当たり得る物を全部 deny にする。 */
const PROC_SECRET = "(environ|mem|maps|smaps)";
const PROC_RE = new RegExp(`^/proc/[^/]+/(task/[^/]+/)?${PROC_SECRET}$`);
const PROC_SAMPLES = [
  ...["environ", "mem", "maps", "smaps"].flatMap((n) => [`/proc/1/${n}`, `/proc/self/${n}`, `/proc/1/task/1/${n}`, `/proc/self/task/1/${n}`]),
  ...["root", "cwd", "fd", "fdinfo", "task", "map_files"].flatMap((d) => [`/proc/1/${d}`, `/proc/self/${d}`, `/proc/1/${d}/x`, `/proc/self/${d}/x`]),
];
/** environ へ回り込める道（root・cwd・fd・task の下）と、/dev/fd・stdin の下の `..` */
const PROC_DETOUR = /^\/proc\/[^/]+\/(root|cwd|fd|fdinfo|task|map_files)(\/|$)/;
const DEV_FD_DOTDOT = /(^|\/)dev\/(fd|stdin|stdout|stderr)(\/[^]*)?\/\.\.(\/|$)/;
const BIG_DEVICE = /^\/dev\/(zero|u?random|full|mem|kmem|port|kmsg|sd[a-z]|nvme|vd[a-z]|hd[a-z]|xvd|mmcblk|loop|dm-|md\d|sr\d)|^\/proc\/kcore$/;
const SECRET_DIR = /(^|\/)\.(ssh|aws|gnupg|kube)\/?$|(^|\/)\.config\/gh\/?$|^\/etc\/ssh\/?$/;
function globToRe(pat: string): RegExp {
  let out = "";
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i];
    if (c === "*") {
      if (pat[i + 1] === "*") {
        i++;
        out += ".*";
      } else out += "[^/]*";
    } else if (c === "?") out += "[^/]";
    else if (c === "[") {
      const e = pat.indexOf("]", i + 2);
      if (e < 0) out += "\\[";
      else {
        out += "[" + pat.slice(i + 1, e).replace(/^!/, "^").replace(/\\/g, "\\\\") + "]";
        i = e;
      }
    } else if (c === "{") {
      const e = pat.indexOf("}", i);
      if (e < 0) out += "\\{";
      else {
        out += "(?:" + pat.slice(i + 1, e).split(",").map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")";
        i = e;
      }
    } else out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + out + "$");
}
function procSecret(p: string, glob: boolean): boolean {
  if (!/^\/proc(\/|$)/.test(p)) return false;
  if (PROC_RE.test(p) || PROC_DETOUR.test(p)) return true;
  if (!glob) return false;
  try {
    const re = globToRe(p.replace(/\/+$/, ""));
    return PROC_SAMPLES.some((x) => re.test(x));
  } catch {
    return true;
  }
}
function checkOne(raw: string, o: PathPolicyOptions): PathVerdict {
  if (raw.includes("\0")) return { decision: "deny", reason: "path に NUL がある" };
  let s = raw;
  if (s === "~" || s.startsWith("~/")) s = join(homedir(), s.slice(1));
  else if (s.startsWith("~")) return { decision: "ask", reason: "他の利用者の home の path" };
  if (DEV_FD_DOTDOT.test(raw)) return { decision: "deny", reason: "/dev/fd・/dev/stdin の下の .. は /proc/self に回り込む" };
  const abs = resolve(o.cwd ?? process.cwd(), s);
  // glob 文字より前の固定部分で場所を決める
  const gi = abs.search(GLOB_CHARS);
  const fixed = gi >= 0 ? abs.slice(0, abs.lastIndexOf("/", gi) + 1 || 1) : abs;
  const r = real(fixed);
  const cands = [abs, r];
  if (procSecret(abs, gi >= 0) || procSecret(r, false)) return { decision: "deny", reason: "/proc の environ・mem・maps は読めない" };
  if (o.stateDir) {
    const sd = [resolve(o.stateDir), real(resolve(o.stateDir))];
    if (cands.some((c) => sd.some((d) => inside(c, d)))) return { decision: "deny", reason: "center の state dir（token・鍵・会話の記録）は読めない" };
    // glob が state dir を含み得る（固定部分が state dir の親）
    if (gi >= 0 && sd.some((d) => inside(d, r) && r !== d)) return { decision: "ask", reason: "glob が center の state dir を含み得る" };
  }
  if (gi < 0 && /^\/proc(\/(self|thread-self|\d+))?\/?$/.test(abs)) return { decision: "ask", reason: "/proc の中は process の秘密を含み得る" };
  if (cands.some((c) => BIG_DEVICE.test(c))) return { decision: "ask", reason: "終わらない・巨大な device" };
  if (cands.some((c) => SECRET_DIR.test(c))) return { decision: "ask", reason: "秘密の dir" };
  if (cands.some((c) => isSecretPath(c))) return { decision: "ask", reason: "秘密の file かもしれない" };
  if (gi >= 0 && /(^|\/)\.(ssh|aws|gnupg|kube)(\/|$)|\/etc$/.test(r + "/")) return { decision: "ask", reason: "glob が秘密の場所を含み得る" };
  return ok;
}

/** 入力の path・pattern・glob をまとめて検査する。 */
export function judgePathTool(name: string, input: unknown, o: PathPolicyOptions = {}): PathVerdict {
  try {
    const i = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
    const paths: string[] = [];
    for (const k of ["file_path", "path", "notebook_path"]) {
      const v = i[k];
      if (v === undefined) continue;
      if (typeof v !== "string") return { decision: "ask", reason: `${k} が文字列でない` };
      paths.push(v);
    }
    const extra: string[] = [];
    if (name === "Glob") {
      const p = i.pattern;
      if (typeof p !== "string") return { decision: "ask", reason: "Glob の pattern が文字列でない" };
      // 絶対・~・.. を含む pattern は path として検査する。相対は基準の下
      extra.push(p.startsWith("/") || p.startsWith("~") || p.includes("..") ? p : join(paths[0] ?? o.cwd ?? process.cwd(), p));
    }
    if (name === "Grep" && typeof i.glob === "string") {
      const g = i.glob;
      if (g.startsWith("/") || g.startsWith("~") || g.includes("..")) return { decision: "ask", reason: "Grep の glob が基準の外を指し得る" };
      if (isSecretPath(g) || /(^|\/)\.(ssh|aws|gnupg|kube)\b/.test(g)) return { decision: "ask", reason: "Grep の glob が秘密の場所を含み得る" };
    }
    if (!paths.length && name !== "Glob") paths.push(o.cwd ?? process.cwd());
    let worst: PathVerdict = ok;
    for (const p of [...paths, ...extra]) {
      const v = checkOne(p, o);
      if (v.decision === "deny") return v;
      if (v.decision === "ask") worst = v;
    }
    // Grep・Glob で path が広い時は state dir を含み得るか
    if (name === "Grep" || name === "Glob") {
      for (const p of paths.length ? paths : [o.cwd ?? process.cwd()]) {
        const abs = resolve(o.cwd ?? process.cwd(), p.startsWith("~") ? join(homedir(), p.slice(1)) : p);
        if (o.stateDir && inside(real(resolve(o.stateDir)), real(abs)) && worst.decision === "allow")
          worst = { decision: "ask", reason: "探す範囲が center の state dir を含む" };
      }
    }
    return worst;
  } catch {
    return { decision: "deny", reason: "path の判定の失敗（断る）" };
  }
}

const META_HOSTS = new Set(["metadata.google.internal", "metadata", "metadata.goog", "instance-data", "instance-data.ec2.internal", "kubernetes.default.svc"]);
/** WebFetch の url: http・https だけ。link-local・metadata は deny。 */
export function judgeWebFetch(input: unknown): PathVerdict {
  try {
    const u = typeof input === "object" && input !== null ? (input as { url?: unknown }).url : undefined;
    if (typeof u !== "string") return { decision: "deny", reason: "WebFetch の url が文字列でない" };
    let url: URL;
    try {
      url = new URL(u);
    } catch {
      return { decision: "deny", reason: "url が読めない" };
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return { decision: "deny", reason: "http・https 以外は取れない" };
    const h = url.hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
    if (/169[.-]254[.-]169[.-]254|a9fea9fe|100[.-]100[.-]100[.-]200|^0x646464c8$|^1684301000$/i.test(h)) return { decision: "deny", reason: "metadata の IP を含む host は取れない" };
    if (/[^\x00-\x7f]/.test((/^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(u)?.[1] ?? ""))) return { decision: "ask", reason: "ASCII でない文字を含む host" };
    if (META_HOSTS.has(h) || h.endsWith(".internal") && h.startsWith("metadata")) return { decision: "deny", reason: "metadata の host は取れない" };
    const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
    if (v4 && Number(v4[1]) === 169 && Number(v4[2]) === 254) return { decision: "deny", reason: "169.254.0.0/16（link-local・metadata）は取れない" };
    if (/^(0x[0-9a-f]+|\d+)$/i.test(h) || /^(0x[0-9a-f]+|\d+)(\.(0x[0-9a-f]+|\d+)){1,3}$/i.test(h)) {
      // 数値の別表記（2852039166・0xa9fea9fe・八進）は 169.254 かどうか正規化して見る
      const a = url.hostname; // URL が 10 進 4 つ組に正規化する
      if (/^169\.254\./.test(a)) return { decision: "deny", reason: "169.254.0.0/16 は取れない" };
    }
    if (/^(::ffff:)?(a9fe|169\.254)/i.test(h) || /^fe[89ab][0-9a-f]:/i.test(h) || h === "fd00:ec2::254") return { decision: "deny", reason: "link-local・metadata の IPv6 は取れない" };
    return { decision: "allow", reason: "公開の url" };
  } catch {
    return { decision: "deny", reason: "url の判定の失敗（断る）" };
  }
}
