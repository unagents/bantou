import { isMap, isScalar, isSeq, parseAllDocuments, type Scalar, type YAMLMap } from "yaml";

/**
 * 文書の先頭の frontmatter の読み。binone の server（frontmatter.rs: read_request・part）と同じ規則を、center の関数として持つ。
 * - 依頼の本文: `protocol`・`project`・`kind`・`tags` を読み、block を切った後を本文にする（`readRequest`）。
 * - 成果物の文書: 承認（`approval: approved` と実在する `approved_at`）を読み、block を切った後を本文にする（`partDocument`）。
 * どちらも失敗しない。
 */

const FENCE = "---";

export type Managed = { protocol: string; project: string; kind: string; tags: string[] };
export type Approval = { approved: boolean; approvedAt?: string };

const isFence = (line: string): boolean => line.replace(/\n$/, "").replace(/\r$/, "") === FENCE;

/** 先頭行が `---` で、次の `---` の行が在る時の `{ block, rest }`（block = 2 つの `---` の間、rest = 閉じる行の後ろ）。無ければ null。 */
function blockOf(text: string): { block: string; rest: string } | null {
  const lines = text.match(/[^\n]*\n|[^\n]+/g) ?? [];
  const first = lines[0];
  if (first === undefined || !isFence(first)) return null;
  const start = first.length;
  let at = start;
  for (const line of lines.slice(1)) {
    if (isFence(line)) return { block: text.slice(start, at), rest: text.slice(at + line.length) };
    at += line.length;
  }
  return null;
}

/** block を YAML の mapping として読む（最初の文書。どれかの文書に誤りが在る・mapping でない・空は null）。 */
function mappingOf(block: string): YAMLMap | null {
  const docs = parseAllDocuments(block);
  const list = Array.isArray(docs) ? docs : [docs];
  if (list.some((doc) => doc.errors.length > 0)) return null;
  const first = list[0]?.contents;
  return isMap(first) ? first : null;
}

const INTEGER = /^[-+]?(0x[0-9a-fA-F]+|0o[0-7]+|\d+)$/;

/** 値が文字列・数・真偽ならその文字列（数は書かれた形のまま、整数は整数の形）。他（null・配列・mapping）は undefined。 */
function scalarText(node: unknown): string | undefined {
  if (!isScalar(node)) return undefined;
  const { value } = node as Scalar;
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number") {
    const source = (node as Scalar).source;
    if (source !== undefined && !(Number.isInteger(value) && INTEGER.test(source))) return source;
    return String(value);
  }
  return undefined;
}

/** mapping の `key`（文字列の鍵）の値の node。 */
function itemOf(items: YAMLMap, key: string): unknown {
  for (const pair of items.items) {
    if (isScalar(pair.key) && pair.key.value === key) return pair.value;
  }
  return undefined;
}

function managedOf(items: YAMLMap): Managed {
  const text = (key: string): string => scalarText(itemOf(items, key)) ?? "";
  const tagsNode = itemOf(items, "tags");
  let tags: string[] = [];
  if (isSeq(tagsNode)) {
    tags = tagsNode.items.map(scalarText).filter((tag): tag is string => tag !== undefined && tag !== "");
  } else {
    const one = scalarText(tagsNode);
    if (one) tags = [one];
  }
  return { protocol: text("protocol"), project: text("project"), kind: text("kind"), tags };
}

/**
 * 依頼の本文を frontmatter で切って、管理の 4 項目と本文にする。block が YAML の mapping として読める時だけ切る。
 * block が無い・閉じない・mapping でない時は、4 項目が全て空で、本文は全文のまま。
 */
export function readRequest(text: string): { managed: Managed; body: string } {
  const empty = { managed: { protocol: "", project: "", kind: "", tags: [] }, body: text };
  const found = blockOf(text);
  if (!found) return empty;
  const items = mappingOf(found.block);
  if (!items) return empty;
  return { managed: managedOf(items), body: found.rest };
}

/** `YYYY-MM-DD` で、グレゴリオ暦に実在する日。 */
export function isDay(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return days !== undefined && day >= 1 && day <= days;
}

/** block の承認: `approval` が `approved` で、`approved_at` が実在する日の時だけ承認済み（日は書かれたまま）。 */
function approvalOf(block: string): Approval {
  const items = mappingOf(block);
  if (!items) return { approved: false };
  const word = itemOf(items, "approval");
  const day = itemOf(items, "approved_at");
  // 文字列の値だけ（数・日付型に読める値は承認として読まない）
  if (isScalar(word) && word.value === "approved" && isScalar(day) && typeof day.value === "string" && isDay(day.value)) {
    return { approved: true, approvedAt: day.value };
  }
  return { approved: false };
}

/**
 * 成果物の文書を frontmatter で切って、承認と本文にする。block は YAML でなくても切る（閉じる行が在れば）。
 * block が無い・閉じない時は、承認なしで本文は全文。
 */
export function partDocument(text: string): { approval: Approval; body: string } {
  const found = blockOf(text);
  if (!found) return { approval: { approved: false }, body: text };
  return { approval: approvalOf(found.block), body: found.rest };
}
