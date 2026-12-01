import { networkInterfaces } from "node:os";
import type { CenterEndpoint } from "@agent-hand/bantou-protocol";

/**
 * center の居場所（bantou protocol 2.1.0 の `center`）。center が自分の interface から候補を集めて申告する。
 * 設計は docs/design/protocol-center-endpoint.md。設定画面の「接続設定の IP」1 個には依らない。
 */

/** os.networkInterfaces() のうち、ここで使う部分（テストで差し替える）。 */
export type InterfaceAddress = { address: string; family: string | number; internal: boolean };
export type Interfaces = () => Record<string, InterfaceAddress[] | undefined>;

const isLoopback = (h: string): boolean => ["127.0.0.1", "localhost", "::1", "[::1]"].includes(h) || h.startsWith("127.");
const isWildcard = (h: string): boolean => ["0.0.0.0", "::", "[::]"].includes(h);

const isV4 = (a: InterfaceAddress): boolean => a.family === "IPv4" || a.family === 4;

/** link-local（IPv4 169.254.0.0/16、IPv6 fe80::/10）。別の機械からは届かない（IPv6 は zone が要る）。 */
function isLinkLocal(address: string, v4: boolean): boolean {
  if (v4) return address.startsWith("169.254.");
  return /^fe[89ab]/i.test(address);
}

/** LAN の private address（IPv4 10/8・172.16/12・192.168/16、IPv6 fc00::/7）。候補の先に並べる。 */
function isPrivate(address: string, v4: boolean): boolean {
  if (!v4) return /^f[cd]/i.test(address);
  const p = address.split(".").map(Number);
  return p[0] === 10 || (p[0] === 172 && p[1]! >= 16 && p[1]! <= 31) || (p[0] === 192 && p[1] === 168);
}

/**
 * center に届く address の候補（`center.hosts`）。
 * - bind が特定の address（loopback・wildcard 以外）なら、その 1 個。
 * - bind が wildcard なら、interface の address。loopback・link-local は除く。待ち受けの family に合わせる（`0.0.0.0` は IPv4 だけ、`::` は両方）。
 *   並びは LAN の private address が先、その他（Tailscale など）が後。同じ組の中は interface の並びのまま。
 * - bind が loopback なら、interface からは 0 個（別の機械からは届かない）。
 * - publicHost（config。手で足す候補）が在れば先頭に足す。他の候補は消さない。
 */
export function collectHosts(o: { bind: string; publicHost?: string; interfaces?: Interfaces }): string[] {
  const bare = o.bind.startsWith("[") && o.bind.endsWith("]") ? o.bind.slice(1, -1) : o.bind;
  let found: string[] = [];
  if (isWildcard(o.bind)) {
    const v4only = bare === "0.0.0.0";
    const lan: string[] = [];
    const rest: string[] = [];
    for (const list of Object.values((o.interfaces ?? (networkInterfaces as Interfaces))())) {
      for (const a of list ?? []) {
        const v4 = isV4(a);
        if (a.internal || isLoopback(a.address) || isLinkLocal(a.address, v4)) continue;
        if (v4only && !v4) continue;
        // zone 付き（`%en0`）は別の機械では使えない
        if (a.address.includes("%")) continue;
        (isPrivate(a.address, v4) ? lan : rest).push(a.address);
      }
    }
    found = [...lan, ...rest];
  } else if (!isLoopback(o.bind)) {
    found = [bare];
  }
  return [...new Set([...(o.publicHost ? [o.publicHost] : []), ...found])];
}

/**
 * launch・center-info に載せる `center`。token は `/ws/worker` 用の派生 token（launch の `ws` の URL に入れる物と同じ値）を渡す。
 * 候補が 0 個（loopback で待ち受けていて、手で足した物も無い）なら undefined。
 */
export function centerEndpointOf(o: { bind: string; port: number; workerToken: string; publicHost?: string; interfaces?: Interfaces }): CenterEndpoint | undefined {
  const hosts = collectHosts(o);
  if (hosts.length === 0) return undefined;
  return { hosts, port: o.port, token: o.workerToken };
}

/** 2 つの `center` が同じか（候補の並びも含めて）。 */
export function sameEndpoint(a: CenterEndpoint | undefined, b: CenterEndpoint | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.port === b.port && a.token === b.token && a.hosts.length === b.hosts.length && a.hosts.every((h, i) => h === b.hosts[i]);
}

/** log 用: 候補の host と port（token は出さない）。 */
export const describeEndpoint = (c: CenterEndpoint | undefined): string => (c === undefined ? "(候補なし)" : `hosts=[${c.hosts.join(", ")}] port=${c.port}`);
