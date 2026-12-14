import { OpenspecFailure, withOpenspecSession, type OpenspecOptions, type OpenspecSession } from "./openspec-session.js";
import { partDocument, readRequest, type Approval } from "./request-frontmatter.js";
import {
  ARTIFACT_ITEM,
  BODY_ITEM,
  HISTORY_ITEM,
  LIST_ITEMS,
  RequestError,
  documentText,
  documentsOf,
  isArchived,
  kindOf,
  listRequirements,
  listSchemas,
  readChangeStatus,
  showRequirement,
  wordOf,
  type MissingSource,
  type RequirementDoc,
} from "./request-openspec.js";
import { statusWordOf, type ListedRequirement } from "./session-requests.js";

/** 成果物の文書 1 つ（specs は capability ごと）。 */
export type RequestArtifact = {
  name: string;
  capability: string | null;
  /** status が答えた語、または archive 済みの change では list の成果物の値。 */
  status: string;
  /** 状態が done（文書が在る）。完了・承認を意味しない。 */
  present: boolean;
  approval: Approval;
};

/** 依頼の詳細（GraphQL の SessionRequestDetail）。null = 読めない（空は "" や []）。 */
export type RequestDetail = {
  id: string;
  title: string | null;
  lane: string | null;
  project: string | null;
  kind: string | null;
  protocol: string | null;
  tags: string[] | null;
  change: string | null;
  /** ミリ秒。 */
  updatedAt: number | null;
  body: string | null;
  /** 常に空（protocol の手順を読む元が無い）。 */
  steps: never[];
  /** 常に空（履歴を取り出せる元が無い。missingSources に history の行）。 */
  history: never[];
  /** null = 成果物を読んでいない。順は OpenSpec MCP の順のまま。 */
  artifacts: RequestArtifact[] | null;
  missingSources: MissingSource[];
  deletable: boolean;
};

const HISTORY_ROW: MissingSource = {
  service: "bantou",
  kind: "not_found",
  item: HISTORY_ITEM,
  reason: "no_source",
  artifact: null,
  detail: "履歴を取り出せる元がありません（bantou は依頼ごとの履歴を持たず、OpenSpec MCP にも履歴がありません）",
};

const row = (init: Partial<MissingSource> & Pick<MissingSource, "kind" | "detail">): MissingSource => ({
  service: "openspec",
  item: null,
  reason: null,
  artifact: null,
  ...init,
});

/** `list` の status が draft / todo の時だけ消せる（status が無い・空は消せない）。 */
export function isDeletableRow(requirement: Pick<ListedRequirement, "status">): boolean {
  const { status } = requirement;
  return typeof status === "string" && status.trim() !== "" && (status === "draft" || status === "todo");
}

/** 本文の行（show を読めなかった理由）。reason は show_unsupported / not_found / unavailable。 */
function bodyRow(id: string, reason: "show_unsupported" | "not_found" | "unavailable", cause?: string): MissingSource {
  const [kind, detail] =
    reason === "not_found"
      ? ["not_found", `show が依頼 ${id} を返さなかった`]
      : reason === "show_unsupported"
        ? ["external_unavailable", "OpenSpec MCP に本文を読むのに要る物が無い"]
        : ["external_unavailable", `依頼 ${id} を show で読めなかった`];
  return row({ kind, reason, item: BODY_ITEM, detail: cause ? `${detail}: ${cause}` : detail });
}

/** `status` を読めなかった時の成果物の行。届かない・切れた・時間切れは unavailable、他（失敗の答え・読めない答え・道具が無い）は unreadable。 */
function statusRow(failure: OpenspecFailure): MissingSource {
  const unavailable = failure.kind === "unavailable" || failure.kind === "lost";
  const detail = failure.kind === "not_supported" ? `OpenSpec MCP に status を読むのに要る物が無い: ${failure.missing.join("・")}` : failure.message;
  return row({ kind: kindOf(failure), reason: unavailable ? "unavailable" : "unreadable", item: ARTIFACT_ITEM, detail });
}

const artifactRow = (reason: "unavailable" | "unreadable", detail: string, artifact?: string): MissingSource =>
  row({ kind: "external_unavailable", reason, item: ARTIFACT_ITEM, detail, artifact: artifact ?? null });

/** 依頼を描けない時（list を読めない）: id だけで、読めない項目と原因の行を返す（空の依頼のようには出さない）。 */
function undrawn(id: string, failure: OpenspecFailure): RequestDetail {
  const kind = kindOf(failure);
  return {
    id,
    title: null,
    lane: null,
    project: null,
    kind: null,
    protocol: null,
    tags: null,
    change: null,
    updatedAt: null,
    body: null,
    steps: [],
    history: [],
    artifacts: null,
    missingSources: [
      row({ kind, item: LIST_ITEMS, detail: failure.message }),
      row({ kind, reason: "unavailable", item: BODY_ITEM, detail: failure.message }),
      HISTORY_ROW,
    ],
    deletable: false,
  };
}

/** 承認: 成果物の文書の frontmatter の承認だけ（requirement の成果物の値 approved では承認済みにしない）。読めない時は承認なし（行にしない）。 */
async function approvalOf(openspec: OpenspecSession, store: string, change: string, artifact: string, capability?: string): Promise<Approval> {
  try {
    return partDocument(await documentText(openspec, store, change, artifact, capability)).approval;
  } catch {
    return { approved: false };
  }
}

const NO_APPROVAL: Approval = { approved: false };

/** status が答える change の成果物（答えの順のまま。文書ごと、specs は capability ごと）。 */
async function artifactsOf(openspec: OpenspecSession, store: string, change: string, id: string): Promise<{ artifacts: RequestArtifact[] | null; rows: MissingSource[] }> {
  let status;
  try {
    status = await readChangeStatus(openspec, store, id);
  } catch (e) {
    if (e instanceof OpenspecFailure) return { artifacts: null, rows: [statusRow(e)] };
    throw e;
  }
  const artifacts: RequestArtifact[] = [];
  const rows: MissingSource[] = [];
  for (const found of status.artifacts) {
    const present = found.status === "done";
    const paths = status.artifactPaths[found.id];
    const documents = paths && present ? documentsOf(paths.outputPath, status.changeRoot, paths.existingOutputPaths) : ({ kind: "single" } as const);
    const element = (capability: string | null, approval: Approval): RequestArtifact => ({
      name: found.id,
      capability,
      status: found.status,
      present,
      approval,
    });
    if (documents.kind === "capabilities") {
      for (const capability of documents.list) artifacts.push(element(capability, await approvalOf(openspec, store, change, found.id, capability)));
    } else if (documents.kind === "unreadable") {
      rows.push(artifactRow("unreadable", documents.why, found.id));
    } else {
      artifacts.push(element(null, present ? await approvalOf(openspec, store, change, found.id) : NO_APPROVAL));
    }
  }
  return { artifacts, rows };
}

/**
 * archive 済みの change の成果物: `status` が答えないので、list の成果物の鍵と語から作る。
 * 並びは schema の成果物の順（schema を調べられなければ・無ければ鍵の順。schema に無い物は後ろへ鍵の順）。specs は読めない行（capability の一覧を得られない）。
 */
async function archivedArtifactsOf(openspec: OpenspecSession, store: string, change: string, listed: ListedRequirement): Promise<{ artifacts: RequestArtifact[] | null; rows: MissingSource[] }> {
  if (!listed.artifacts) {
    return { artifacts: [], rows: [artifactRow("unreadable", "list が artifacts を返さないので、archive した change の成果物が分からない")] };
  }
  const keys = listed.artifacts.map(([name, value]) => ({ name, word: wordOf(value) }));
  if (listed.schema) {
    try {
      const order = (await listSchemas(openspec, store)).find((schema) => schema.name === listed.schema);
      if (order) {
        const rank = (name: string): number => {
          const at = order.artifacts.indexOf(name);
          return at < 0 ? Number.MAX_SAFE_INTEGER : at;
        };
        // 安定: 同じ順位は鍵の順のまま
        keys.sort((a, b) => rank(a.name) - rank(b.name));
      }
    } catch {
      // schema を調べられなければ鍵の順
    }
  }
  const artifacts: RequestArtifact[] = [];
  const rows: MissingSource[] = [];
  for (const { name, word } of keys) {
    if (name === "specs") {
      rows.push(artifactRow("unreadable", "archive した change は status を答えず、capability の一覧を得られない", name));
      continue;
    }
    const present = word === "done";
    artifacts.push({ name, capability: null, status: word, present, approval: present ? await approvalOf(openspec, store, change, name) : NO_APPROVAL });
  }
  return { artifacts, rows };
}

async function readWith(openspec: OpenspecSession, session: string, id: string): Promise<RequestDetail> {
  let listed: ListedRequirement | undefined;
  try {
    listed = (await listRequirements(openspec, session)).find((requirement) => requirement.id === id);
  } catch (e) {
    if (e instanceof OpenspecFailure) return undrawn(id, e);
    throw e;
  }
  if (!listed) throw new RequestError("NOT_FOUND", `依頼 ${id} が OpenSpec MCP に無い（既に消えている可能性があります）`);

  const rows: MissingSource[] = [];
  // 本文: show（id 指定）。読めなければ、title・状態・change は list の行から出し、本文と管理の 4 項目は読めない
  let doc: RequirementDoc | undefined;
  try {
    doc = await showRequirement(openspec, session, id);
    if (!doc) rows.push(bodyRow(id, "not_found"));
  } catch (e) {
    if (!(e instanceof OpenspecFailure)) throw e;
    rows.push(bodyRow(id, e.kind === "not_supported" ? "show_unsupported" : e.kind === "tool_failed" ? "not_found" : "unavailable", e.message));
  }
  const text = doc ? readRequest(doc.body) : undefined;
  const change = (doc?.change ?? listed.change) || null;

  let artifacts: RequestArtifact[] | null = [];
  if (change) {
    const read = isArchived(listed) ? await archivedArtifactsOf(openspec, session, change, listed) : await artifactsOf(openspec, session, change, id);
    artifacts = read.artifacts;
    rows.push(...read.rows);
  }
  rows.push(HISTORY_ROW);

  return {
    id,
    title: doc?.title ?? listed.title ?? "",
    lane: statusWordOf(listed),
    project: text ? text.managed.project : null,
    kind: text ? text.managed.kind : null,
    protocol: text ? text.managed.protocol : null,
    tags: text ? text.managed.tags : null,
    change,
    updatedAt: doc?.updatedAt ?? listed.updatedAt ?? null,
    body: text ? text.body : null,
    steps: [],
    history: [],
    artifacts,
    missingSources: rows,
    deletable: isDeletableRow(listed),
  };
}

/**
 * 依頼 1 件の詳細を、開くたびに OpenSpec MCP から読んで返す（答えは残さない）。`list` → `show`（id）→ `status`（成果物）。
 * 依頼が無ければ NOT_FOUND。OpenSpec MCP に届かない時は、空の依頼のようには出さず、読めない項目と原因を返す。
 */
export async function readRequestDetail(session: string, id: string, options: OpenspecOptions): Promise<RequestDetail> {
  try {
    return await withOpenspecSession(options, (openspec) => readWith(openspec, session, id));
  } catch (e) {
    if (e instanceof OpenspecFailure && e.kind === "unavailable") return undrawn(id, e);
    throw e;
  }
}
