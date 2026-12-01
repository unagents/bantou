import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isCenterEndpoint, type CenterEndpoint } from "@agent-hand/bantou-protocol";

/**
 * center の居場所の覚え（bantou protocol 2.1.0）。center の名前（message の送り主）ごとに、最新の `center` を 1 個持つ。
 * launch の `center` と `center-info` のどちらで来ても置き換える。worker の tracker は繋ぐたびにここを引く。
 * 再起動をまたぐ: `<workspace>/centers.json`（`state.json`・`pending-jobs.json` と同じ流儀。ws の派生 token が生で入るので 0600）。
 */
export const CENTERS_FILE = "centers.json";

export interface CenterBook {
  /** 覚えている最新の center。無ければ undefined。 */
  get(name: string): CenterEndpoint | undefined;
  /** 置き換える。中身が変わったら true（同じなら何も書かない）。 */
  set(name: string, center: CenterEndpoint): boolean;
  /** 消す（center の無い launch を受けた = 旧い center）。消したら true。 */
  forget(name: string): boolean;
  /** 覚えている center の名前。 */
  names(): string[];
  /** 書き込みが終わるのを待つ（停止時・テスト用）。 */
  flush(): Promise<void>;
}

const same = (a: CenterEndpoint, b: CenterEndpoint): boolean =>
  a.port === b.port && a.token === b.token && a.hosts.length === b.hosts.length && a.hosts.every((h, i) => h === b.hosts[i]);

/** file を読んで覚えを作る。file が無い・壊れている時は空から始める（壊れた項目は読み飛ばす）。 */
export async function loadCenterBook(workspace: string, log: (msg: string) => void = () => {}): Promise<CenterBook> {
  const path = join(workspace, CENTERS_FILE);
  const map = new Map<string, CenterEndpoint>();
  try {
    const d = JSON.parse(await readFile(path, "utf8")) as { centers?: unknown };
    if (typeof d.centers === "object" && d.centers !== null && !Array.isArray(d.centers)) {
      for (const [name, c] of Object.entries(d.centers)) {
        if (name.length > 0 && isCenterEndpoint(c)) map.set(name, { hosts: [...c.hosts], port: c.port, token: c.token });
      }
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") log(`center の覚えを読めない（空から始める）: ${path} ${e instanceof Error ? e.message : String(e)}`);
  }

  let chain: Promise<void> = Promise.resolve();
  const save = (): void => {
    const text = JSON.stringify({ centers: Object.fromEntries(map) }, null, 2) + "\n";
    chain = chain.then(async () => {
      const tmp = join(workspace, `.${CENTERS_FILE}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`);
      try {
        await mkdir(workspace, { recursive: true });
        await writeFile(tmp, text, { mode: 0o600 });
        await rename(tmp, path);
      } catch (e) {
        await unlink(tmp).catch(() => {});
        log(`center の覚えを書けない: ${path} ${e instanceof Error ? e.message : String(e)}`);
      }
    });
  };

  return {
    get: (name) => map.get(name),
    set(name, center) {
      const prev = map.get(name);
      if (prev !== undefined && same(prev, center)) return false;
      map.set(name, { hosts: [...center.hosts], port: center.port, token: center.token });
      save();
      return true;
    },
    forget(name) {
      if (!map.delete(name)) return false;
      save();
      return true;
    },
    names: () => [...map.keys()],
    flush: () => chain,
  };
}

/** log 用: 候補の host と port（token は出さない）。 */
export const describeCenter = (c: CenterEndpoint): string => `hosts=[${c.hosts.join(", ")}] port=${c.port}`;
