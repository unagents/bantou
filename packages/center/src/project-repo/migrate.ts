/**
 * 既存の session（記録に repository の無い、この仕組みの前の session）を新しい配置へ移す段取り（#228）。
 * 設計の記録は docs/design/project-repository.md の 5 節・16 節（D1・D11・D12）。
 *
 * 流れ:
 * 1. center の起動の直後、session を起こす前に、<path>/repo に空のローカル git を置く（prepareRepositoryMigration）。記録に prepared（置けなければ blocked と理由）を持つ。
 *    session はこの時点では旧い配置（起点 = path）のまま起きる。
 * 2. 動いている session には、手が空いた時に center が移行の依頼を入れる（createMigrationTrigger → resession.requestMigration）。
 *    session は引継ぎを書いて session_resession で渡す（今のリセッションの仕組み。安全確認もそのまま）。
 * 3. リセッションの再起動（sessions.restartFresh）と、引継ぎつきの眠りからの起床（sessions.wake）が、prepared の session の起点を <path>/repo に替える。
 *    最初の指示は、引継ぎと、旧環境の後始末の指示（migrationNoteText）。
 * center は path の中身を動かさず、消さない。
 */
import { lstat, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { AgentEvent } from "../agents/types.js";
import { DEFAULT_WORDING, type AgentWording } from "../agents/wording.js";
import type { Logger } from "../log.js";
import { LOCK_FILE_NAME } from "../conversation/process-guard.js";
import { BARE_DIR, MAIN_WORKTREE, REPO_DIR, type ProjectRepository, type RepoLayout } from "./contract.js";

/**
 * 移行の途中の状態（SavedSession.repositoryMigration）。repository が入った記録には無い。
 * prepared = 新しい置き場（<path>/repo）は在る。起点はまだ path（切り替えは次のリセッション・引継ぎつきの起床）。
 * blocked = 置き場を用意できなかった（reason に理由）。旧い配置のまま動く。次の center の起動でもう一度試す。
 */
export interface RepositoryMigration {
  state: "prepared" | "blocked";
  reason?: string;
}

/** 移行した session の記録に入れる定義（空のローカル git）。 */
export const MIGRATED_REPOSITORY: ProjectRepository = { layout: 1, ref: { kind: "local" } };

/** 1 件の置き場の用意を待つ上限（git が返って来ない置き場で center の起動を止めない）。 */
export const MIGRATION_PREPARE_TIMEOUT_MS = 30_000;

/**
 * 新しい置き場を用意する（投げない）。版 1 の形で既に在ればそのまま使う（前の起動の続き）。
 * `repo` という名前が在って版 1 の形でない時は、触らずに blocked（D1）。git が無い・書けない等も blocked。timeoutMs を過ぎても終わらなければ blocked（待たない）。
 */
export async function prepareRepositoryMigration(projectPath: string, layout: Pick<RepoLayout, "exists" | "initLocal">, timeoutMs: number = MIGRATION_PREPARE_TIMEOUT_MS): Promise<RepositoryMigration> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<RepositoryMigration>((r) => {
    timer = setTimeout(() => r({ state: "blocked", reason: `新しい置き場の用意が ${Math.round(timeoutMs / 1000)} 秒で終わらない` }), timeoutMs);
  });
  try {
    return await Promise.race([prepareNow(projectPath, layout), late]);
  } finally {
    clearTimeout(timer);
  }
}

async function prepareNow(projectPath: string, layout: Pick<RepoLayout, "exists" | "initLocal">): Promise<RepositoryMigration> {
  const repo = join(projectPath, REPO_DIR);
  try {
    if (await layout.exists(projectPath)) return { state: "prepared" };
    const there = await lstat(repo).then(
      () => true,
      (e: NodeJS.ErrnoException) => {
        if (e.code === "ENOENT") return false;
        throw e;
      },
    );
    if (there) return { state: "blocked", reason: `${repo} が既に在り、新しい配置の形でない（この session は移さない。別の名前に変えるか退けると、次の center の起動で用意し直す）` };
    await mkdir(projectPath, { recursive: true });
    await layout.initLocal(projectPath);
    return { state: "prepared" };
  } catch (e) {
    return { state: "blocked", reason: `新しい置き場を作れない: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** 移行の依頼を見分ける印。 */
export const MIGRATION_ASK_MARK = "[bantou] 移行の依頼";

/** center が動いている session の入力に入れる 1 行（引継ぎを書いて session_resession で渡させる。改行を含めない）。 */
export const migrationAskText = (path: string, w: AgentWording = DEFAULT_WORDING): string =>
  `${MIGRATION_ASK_MARK}（center から。利用者の許可は要らない）。center の更新で、この session の起点を新しい配置（${join(path, REPO_DIR)}）へ移す。引継ぎ（仕掛かり・止まっている事・次の一手 / 決定と番号つきの未決 / 今の窓口）を書き、道具 session_resession（${w.tool("bantou", "session_resession")}）で渡して turn を終える。center が新しい起点で新しい会話として起動し直し、引継ぎと旧環境の後始末の指示を最初の入力で渡す。動いている worker・サブエージェント・裏の処理や、worker の返事待ちが在る時は、終わった時点で呼ぶ。断られた時も、理由が無くなった時点で呼び直す。待つ間は新しい作業を広げない。file の移動は今は行わない（起動し直した後の指示で行う）。`;

/**
 * 起点を替えた起動の最初の指示に、引継ぎの後ろへ足す文（旧環境の後始末の指示）。
 * center の持ち物（触らせない物）は code から拾った:
 * - conversation.lock（会話の process の印。process-guard.ts の lockFileIn(path)。path の直下）
 * - attachments/・sent-messages.jsonl（添付と発言の記録。置き場は <workspace>/<session> = sessionDir。path と同じ時だけ path の直下に在るので、その時だけ挙げる）
 * - .claude/output-styles/bantou.md（出力スタイルの設定が在る session の、起点の下に center が起動のたびに書く。path の下の物は旧い起点の時の写し）
 */
export function migrationNoteText(o: { path: string; sessionDir?: string | undefined }): string {
  const repo = join(o.path, REPO_DIR);
  const main = join(repo, MAIN_WORKTREE);
  const owned = [
    `${join(o.path, LOCK_FILE_NAME)}（会話の process の印）`,
    ...(o.sessionDir !== undefined && resolve(o.sessionDir) === resolve(o.path) ? [`${join(o.path, "attachments")}（添付）`, `${join(o.path, "sent-messages.jsonl")}（発言の記録）`] : []),
    `${join(o.path, ".claude", "output-styles", "bantou.md")}（旧い起点に center が書いた出力スタイルの写し。今の起点には center が書き直す）`,
  ];
  return [
    "--- 移行の指示（center から。引継ぎとは別の指示） ---",
    `[bantou] center の更新で、この session の起点を新しい配置へ移した。この起動から、起点（cwd）は ${repo}。`,
    `- 旧環境: ${o.path}（今までの起点。今の起点の親フォルダ）`,
    `- 新しい起点: ${repo}。main ブランチの作業ツリーは ${main}（空のローカル git。最初の commit だけ在る）。作業用の作業ツリーは、${repo} で git worktree add して ${join(repo, "<名前>")} に切る。`,
    "引継ぎを読んだ後、続きの作業の前に、旧環境の後始末を 1 回行う:",
    `1. ${o.path} の直下（${repo} を除く）を見て、このプロジェクトの作業 file を ${main} へ移し、そこで commit する。`,
    `2. center の持ち物は、在っても移さない・消さない・書き換えない: ${owned.join("、")}。`,
    `3. ${repo} の中の ${BARE_DIR} と .git には直接触らない（git の命令を通してだけ扱う）。${join(o.path, ".git")} が在っても ${main} へ移さない。`,
    `4. 移さなかった物は消さない。${o.path} に残した物を一覧にして、利用者に報告する。`,
    "--- 移行の指示ここまで ---",
  ].join("\n");
}

/** 依頼を入れた後、まだ移っていない session にもう一度入れるまでの間。 */
export const MIGRATION_REASK_MS = 30 * 60_000;

export interface MigrationTrigger {
  /** AgentEvent を見る（turn の終わり・待機中で、prepared の session に依頼を入れる）。同期で戻り、投げない。 */
  onEvents(session: string, events: readonly AgentEvent[]): void;
}

export interface MigrationTriggerDeps {
  /** session の移行の状態（prepared の時だけ依頼する）。 */
  state: (session: string) => RepositoryMigration["state"] | null | undefined;
  /** 依頼を入れる（resession.requestMigration）。入れたら asked = true。入れられない時は理由。onDropped = 入れた依頼が渡らずに外れた。 */
  request: (session: string, o: { onDropped: () => void }) => Promise<{ asked: boolean; reason?: string }>;
  log: Logger;
  now?: () => number;
  /** 試すまでの間。既定は setImmediate（event を配り終えた後。会話の session は turn の終わりの event の直後に待機中になる）。 */
  defer?: (fn: () => void) => void;
}

/**
 * 動いている session への移行の依頼の出し手。時計で回さず、session の event（turn の終わり・待機中）で試す。
 * 作業中・安全確認に通らない間は入れない（次の event でもう一度試す）。入れた後は MIGRATION_REASK_MS の間は入れ直さない。
 */
export function createMigrationTrigger(deps: MigrationTriggerDeps): MigrationTrigger {
  const now = deps.now ?? Date.now;
  const defer = deps.defer ?? ((fn) => void setImmediate(fn));
  /** 依頼を入れた時刻。 */
  const asked = new Map<string, number>();
  const running = new Set<string>();
  /** 直近の断りの理由（同じ理由を log に繰り返さない）。 */
  const refused = new Map<string, string>();
  const attempt = async (session: string): Promise<void> => {
    try {
      const r = await deps.request(session, { onDropped: () => void asked.delete(session) });
      if (r.asked) {
        asked.set(session, now());
        refused.delete(session);
        deps.log(`新しい配置への移行を依頼した: session=${session}`);
      } else if (refused.get(session) !== r.reason) {
        refused.set(session, r.reason ?? "");
        deps.log(`新しい配置への移行の依頼を見送り（手が空いた時にもう一度）: session=${session} ${r.reason ?? ""}`);
      }
    } catch (e) {
      deps.log(`新しい配置への移行を依頼できない: session=${session} ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      running.delete(session);
    }
  };
  return {
    onEvents(session, events) {
      try {
        if (!events.some((ev) => ev.type === "idle" || (ev.type === "turn-ended" && ev.outcome === "complete"))) return;
        if (deps.state(session) !== "prepared") {
          asked.delete(session);
          refused.delete(session);
          return;
        }
        if (running.has(session)) return;
        const at = asked.get(session);
        if (at !== undefined && now() - at < MIGRATION_REASK_MS) return;
        running.add(session);
        defer(() => void attempt(session));
      } catch (e) {
        deps.log(`移行の依頼の処理で例外: session=${session} ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  };
}
