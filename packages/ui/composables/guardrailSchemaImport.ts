/**
 * Adding a schema from a local `schema.yml` / `schema.yaml` (picked with the browser's file dialog; the same on desktop and web).
 * The file is read only far enough to know it is one YAML document whose top is a mapping with a string `name`: the row keeps the
 * text exactly as it was read (comments, key order, unknown keys, line ends and a BOM stay; nothing is written again from the parsed form).
 * What the schema means to OpenSpec is not judged here, nothing named in it is fetched, and nothing is sent: the row is a draft like one
 * made with the add button, saved only by the dialog's save.
 */
import { isMap, isScalar, parseAllDocuments, parseDocument } from "yaml";
import { schemaNameError } from "./guardrailSchemaSteps";
import type { GuardrailRow, GuardrailTemplate } from "./guardrailSchemas";

/** The new row, or why nothing was added (shown as it is). */
export type SchemaImport = { ok: true; row: GuardrailRow } | { ok: false; error: string };

const BOM = "\uFEFF";
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const fail = (error: string): SchemaImport => ({ ok: false, error: `追加しなかった: ${error}` });

/** A file name the import takes: `.yml` or `.yaml` (the case of the extension does not matter). */
export const isSchemaFileName = (name: string): boolean => /\.ya?ml$/i.test(name);

/** The bytes as UTF-8 text with a BOM kept, or null when they are not UTF-8. */
export function decodeSchemaBytes(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * The draft row for a picked file. `names` are the names already in the draft (saved or not): the same name is refused,
 * never overwritten or renamed. The schema's name is the YAML's `name`, not the file name.
 */
export function importSchemaFile(fileName: string, bytes: Uint8Array, names: string[]): SchemaImport {
  if (!isSchemaFileName(fileName)) return fail("拡張子が .yml か .yaml のファイルを選ぶ");
  if (bytes.length === 0) return fail("ファイルが空");
  const text = decodeSchemaBytes(bytes);
  if (text === null) return fail("UTF-8 として読めない");
  const body = text.startsWith(BOM) ? text.slice(1) : text;
  if (body.trim() === "") return fail("ファイルが空");
  let docs: ReturnType<typeof parseAllDocuments>;
  try {
    docs = parseAllDocuments(body, { uniqueKeys: true });
  } catch (e) {
    return fail(`YAML が読めない: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!Array.isArray(docs) || docs.length === 0) return fail("ファイルが空");
  for (const d of docs) {
    const err = d.errors[0];
    if (!err) continue;
    const line = err.linePos?.[0]?.line;
    const at = line ? `（${line} 行目）` : "";
    if (err.code === "DUPLICATE_KEY") return fail(`キーが重なっている${at}`);
    return fail(`YAML が読めない${at}: ${err.message.split("\n")[0]}`);
  }
  if (docs.length > 1) return fail(`YAML 文書が複数ある（${docs.length} 個。1 つだけにする）`);
  const root = docs[0]!.contents;
  if (!isMap(root)) return fail("一番上が key: value の形でない");
  const n = root.get("name", true);
  if (n === undefined) return fail("name が無い");
  if (!isScalar(n) || typeof n.value !== "string") return fail("name が文字列でない");
  const nameError = schemaNameError(n.value, names);
  if (nameError) return fail(`${nameError}（YAML の name。上書きも改名もしない）`);
  return { ok: true, row: { name: n.value, schema: text, templates: [], saved: false } };
}

/**
 * The templates the steps name (`template:` of the items of `artifacts:`) that are not among the row's templates, in order, once each.
 * Only for a note beside the templates: nothing is fetched or made from them. A text that cannot be read gives none.
 */
export function unregisteredTemplates(schema: string, templates: GuardrailTemplate[]): string[] {
  let js: unknown;
  try {
    const doc = parseDocument(schema.startsWith(BOM) ? schema.slice(1) : schema);
    if (doc.errors.length) return [];
    js = doc.toJS();
  } catch {
    return [];
  }
  if (!isRec(js) || !Array.isArray(js.artifacts)) return [];
  const have = new Set(templates.map((t) => t.path));
  const out: string[] = [];
  for (const a of js.artifacts) {
    if (!isRec(a) || typeof a.template !== "string" || a.template === "") continue;
    if (!have.has(a.template) && !out.includes(a.template)) out.push(a.template);
  }
  return out;
}
