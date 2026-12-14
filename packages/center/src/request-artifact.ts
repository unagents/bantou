import { withOpenspecSession, type OpenspecOptions, type OpenspecSession } from "./openspec-session.js";
import { partDocument } from "./request-frontmatter.js";
import { RequestError, asRequestError, type Documents, documentText, documentsOf, isArchived, listRequirements, readChangeStatus } from "./request-openspec.js";

/** 成果物の中身（preview 用）。 */
export type RequestArtifactContent = { name: string; capability: string | null; content: string };

const invalid = (message: string): RequestError => new RequestError("BAD_USER_INPUT", message);

async function readWith(openspec: OpenspecSession, session: string, id: string, name: string, capability: string | undefined): Promise<RequestArtifactContent> {
  const listed = (await listRequirements(openspec, session)).find((requirement) => requirement.id === id);
  if (!listed) throw new RequestError("NOT_FOUND", `依頼 ${id} が OpenSpec MCP に無い（既に消えている可能性があります）`);
  const change = listed.change;
  if (!change) throw new RequestError("NOT_FOUND", `依頼 ${id} に change が結び付いていないため、成果物はありません`);

  if (isArchived(listed)) {
    // archive 済みの change は status を答えない: 名前は list の成果物の鍵で確かめる。specs は capability の一覧を得られないので断る
    if (!listed.artifacts?.some(([key]) => key === name)) throw invalid(`成果物 ${JSON.stringify(name)} はこの change の成果物に無い`);
    if (name === "specs") throw invalid(`archive した change の ${JSON.stringify(name)} は読めない（capability の一覧を得られない）`);
    if (capability !== undefined) throw invalid(`capability ${JSON.stringify(capability)} が付いているが、${JSON.stringify(name)} は 1 つの文書`);
  } else {
    const status = await readChangeStatus(openspec, session, id);
    const found = status.artifacts.find((artifact) => artifact.id === name);
    if (!found) throw invalid(`成果物 ${JSON.stringify(name)} はこの change の成果物に無い`);
    const paths = status.artifactPaths[name];
    const madeOfFiles = paths?.outputPath.includes("*") ?? false;
    if (!madeOfFiles && capability !== undefined) throw invalid(`capability ${JSON.stringify(capability)} が付いているが、${JSON.stringify(name)} は 1 つの文書`);
    if (madeOfFiles) {
      if (capability === undefined) throw invalid(`${JSON.stringify(name)} は capability ごとの文書: capability が要る`);
      const documents: Documents = paths && found.status === "done" ? documentsOf(paths.outputPath, status.changeRoot, paths.existingOutputPaths) : { kind: "capabilities", list: [] };
      if (documents.kind === "unreadable") throw invalid(`${JSON.stringify(name)} の capability ${JSON.stringify(capability)} を確かめられない: ${documents.why}`);
      if (documents.kind !== "capabilities" || !documents.list.includes(capability)) {
        throw invalid(`capability ${JSON.stringify(capability)} は ${JSON.stringify(name)} の capability に無い`);
      }
    }
  }
  const text = await documentText(openspec, session, change, name, capability);
  return { name, capability: capability ?? null, content: partDocument(text).body };
}

/**
 * 成果物の中身を、開くたびに OpenSpec MCP から読んで返す（残さない）。名前と capability を `status` の成果物で確かめてから `show` を送る。
 * 無い名前・capability の過不足は入力の誤りで、`show` は送らない。先頭の frontmatter は切る。読めない時は理由つきの失敗（空の文は返さない）。
 */
export async function readRequestArtifact(session: string, id: string, name: string, capability: string | undefined, options: OpenspecOptions): Promise<RequestArtifactContent> {
  if (name.trim() === "") throw invalid("成果物の名前が空です");
  try {
    return await withOpenspecSession(options, (openspec) => readWith(openspec, session, id, name, capability));
  } catch (e) {
    throw asRequestError(e, "成果物を読む");
  }
}
