import { Document, isMap, isSeq, parseDocument } from "yaml";

// Only explicit edits rewrite YAML. Loading a definition never normalizes its text.
function documentOf(source: string) {
  const doc: Document = parseDocument(source);
  if (doc.errors.length) throw new Error(doc.errors.map((e) => e.message).join("\n"));
  if (doc.contents === null) doc.contents = doc.createNode({});
  if (!isMap(doc.contents)) throw new Error("schema のルートは mapping にする。YAML 欄で編集できる");
  return doc;
}

export function schemaStepsOf(source: string): { steps: string[]; error: string | null } {
  try {
    const doc = documentOf(source);
    const artifacts = doc.get("artifacts", true);
    if (artifacts === undefined) return { steps: [], error: null };
    if (!isSeq(artifacts)) throw new Error("artifacts は配列にする。YAML 欄で編集できる");
    return {
      steps: artifacts.items.map((item) => {
        const step = new Document(item).clone();
        return step.toString();
      }),
      error: null,
    };
  } catch (e) {
    return { steps: [], error: String(e) };
  }
}

export type SchemaStepEdit =
  | { type: "replace"; index: number; text: string }
  | { type: "add" }
  | { type: "remove"; index: number }
  | { type: "move"; index: number; to: number };

export function editSchemaStep(source: string, edit: SchemaStepEdit): string {
  const doc = documentOf(source);
  let artifacts = doc.get("artifacts", true);
  if (artifacts === undefined) {
    doc.set("artifacts", doc.createNode([]));
    artifacts = doc.get("artifacts", true);
  }
  if (!isSeq(artifacts)) throw new Error("artifacts は配列にする");
  if (edit.type === "add") {
    const ids = new Set(artifacts.items.filter(isMap).map((item) => String(item.get("id"))));
    let n = artifacts.items.length + 1;
    while (ids.has(`step-${n}`)) n++;
    artifacts.add(doc.createNode({ id: `step-${n}`, generates: `step-${n}.md`, description: "", template: "", instruction: "", requires: [] }));
  } else {
    if (!Number.isInteger(edit.index) || edit.index < 0 || edit.index >= artifacts.items.length) throw new Error("工程が見つからない");
    if (edit.type === "replace") {
      const next = parseDocument(edit.text);
      if (next.errors.length) throw new Error(next.errors.map((e) => e.message).join("\n"));
      if (!isMap(next.contents)) throw new Error("工程は id などを持つ YAML mapping にする");
      artifacts.items[edit.index] = next.contents.clone();
    } else if (edit.type === "remove") {
      artifacts.items.splice(edit.index, 1);
    } else {
      if (!Number.isInteger(edit.to) || edit.to < 0 || edit.to >= artifacts.items.length) throw new Error("移動先が範囲外");
      const [item] = artifacts.items.splice(edit.index, 1);
      artifacts.items.splice(edit.to, 0, item!);
    }
  }
  return doc.toString();
}
