import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";

// #286: setup-root.sh が書く nginx の conf（root の道と --rootless の道）が、認証用の page の要求の行を記録しない事。
// conf は script の heredoc をそのまま bash に展開させた物。NGINX_TEST_IMAGE=nginx:1.18-alpine の様に渡すと、docker の使い捨ての
// nginx で `nginx -t` と実際の要求・log まで確かめる（host の nginx には触れない）。無ければ conf の形だけを見る。
const script = readFileSync(fileURLToPath(new URL("../../../../docs/ops/web-setup/setup-root.sh", import.meta.url)), "utf8");
const image = process.env.NGINX_TEST_IMAGE;
const KEY = "nginx-test-proxy-key";
const MARKS = ["MARKFORM0286", "MARK-CODE-286", "MARK-STATE-286"];
const VARS = { NG: "/ng", NGINX_LISTEN: "8788", HOSTNAME_PUB: "web.example.test", NG_ALLOW: "        allow all;", RELAY_SRC: "all", PORT: "9000", PROXY_KEY: KEY, KEY_FILE: "/ng/key.conf" };

function render(target: string): string {
  const at = script.indexOf(`cat >"${target}.new" <<NGX\n`);
  assert.ok(at >= 0, `${target} の heredoc が無い`);
  const from = script.indexOf("\n", at) + 1;
  const body = script.slice(from, script.indexOf("\nNGX\n", from) + 1);
  return execFileSync("bash", ["-c", `cat <<NGX\n${body}NGX\n`], { env: { PATH: process.env.PATH ?? "", ...VARS }, encoding: "utf8" });
}
const main = (servers: string) => `daemon off;\npid /ng/nginx.pid;\nerror_log /ng/logs/error.log info;\nevents {}\nhttp {\naccess_log /ng/logs/access.log;\n${servers}\n}\n`;
const confs = { root: main(render("$SITE")), rootless: render("$NG_CONF") };
/** 届いた header をそのまま返す合成の backend。 */
const ECHO = `server { listen 9000; access_log off; location / { add_header X-Uri $request_uri; return 200 "$http_host|$http_x_forwarded_for|$http_x_bantou_proxy_key|$http_connection|$http_upgrade|$http_cf_access_jwt_assertion"; } }`;

describe("setup-root.sh の nginx の conf（#286）", () => {
  const made: (() => void)[] = [];
  after(() => made.reverse().forEach((f) => f()));

  for (const [name, conf] of Object.entries(confs)) {
    it(`${name}: 認証用の page の location だけが記録を切り、header を書き足さない`, () => {
      const inner = /location \/api\/mcp-auth \{([^}]*)\}/.exec(conf)?.[1];
      assert.ok(inner, "location が無い");
      assert.deepEqual(inner.trim().split("\n").map((l) => l.trim().replace(/\s+/g, " ")), ["access_log off;", "error_log /dev/null crit;", "proxy_pass http://127.0.0.1:9000;"]);
      assert.equal(conf.split("access_log off").length, 2);
    });

    for (const up of [true, false]) {
      it(`${name}: 実際の nginx で、backend が${up ? "在る" : "無い"}時も値が log に無い`, { skip: !image, timeout: 60_000 }, async () => {
        const dir = mkdtempSync(join(tmpdir(), "bantou-nginx-"));
        made.push(() => rmSync(dir, { recursive: true, force: true }));
        for (const d of ["logs", "temp"]) mkdirSync(join(dir, d));
        writeFileSync(join(dir, "key.conf"), `proxy_set_header X-Bantou-Proxy-Key "${KEY}";\n`);
        writeFileSync(join(dir, "nginx.conf"), up ? conf.replace(/\}\s*$/, `${ECHO}\n}\n`) : conf);
        const docker = (...a: string[]) => execFileSync("docker", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
        const args = ["-v", `${dir}:/ng`, "--entrypoint", "nginx", image!, "-c", "/ng/nginx.conf"];
        docker("run", "--rm", ...args, "-t");
        const inside = name === "root" ? 80 : 8788;
        const id = docker("run", "-d", "--rm", "-p", `127.0.0.1::${inside}`, ...args);
        made.push(() => void docker("rm", "-f", id));
        const port = Number(docker("port", id, String(inside)).split("\n")[0]!.split(":").pop());
        const get = (path: string) =>
          new Promise<{ status: number; uri: unknown; body: string }>((ok, ng) => {
            const q = request({ host: "127.0.0.1", port, path, headers: { host: "web.example.test", "cf-access-jwt-assertion": "jwt-1" } }, (res) => {
              let body = "";
              res.setEncoding("utf8").on("data", (d) => (body += d)).on("end", () => ok({ status: res.statusCode ?? 0, uri: res.headers["x-uri"], body }));
            });
            q.on("error", ng).end();
          });
        for (let i = 0; ; i++) {
          if (await get("/ready").then(() => true, () => false)) break;
          assert.ok(i < 50, "nginx が起きない");
          await new Promise((r) => setTimeout(r, 100));
        }
        const other = await get("/api/me?q=OTHER-SEEN");
        for (const path of [`/api/mcp-auth/common/sb/credential/form/${MARKS[0]}`, `/api/mcp-auth/common/sb/credential/callback?code=${MARKS[1]}&state=${MARKS[2]}`, `/api//mcp-auth/%63ommon/${MARKS[0]}?code=${MARKS[1]}`]) {
          const r = await get(path);
          assert.equal(r.status, up ? 200 : 502);
          if (!up) continue;
          assert.equal(r.uri, path, "path と query がそのまま届く");
          assert.equal(r.body, other.body, "他の route と同じ header が届く");
          assert.match(r.body, new RegExp(`^web\\.example\\.test\\|[^|]+\\|${KEY}\\|[^|]*\\|\\|jwt-1$`));
        }
        await new Promise((r) => setTimeout(r, 200));
        const logs = ["access.log", "error.log"].map((f) => readFileSync(join(dir, "logs", f), "utf8")).join("\n") + docker("logs", id);
        assert.ok(logs.includes("OTHER-SEEN"), "他の route の記録は残る");
        for (const m of [...MARKS, KEY]) assert.ok(!logs.includes(m), `log に ${m}`);
      });
    }
  }
});
