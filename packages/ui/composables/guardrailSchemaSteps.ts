/**
 * The steps of an OpenSpec schema (schema.yaml). A step is one item of `artifacts:` (a document of the workflow; keys as OpenSpec has them:
 * id, generates, description, template, instruction, requires); `apply:` is the last stage: its keys can be edited but it cannot be removed.
 * Every operation takes the schema text and returns the new text: the YAML is read as a Document (comments and key order kept) and only
 * `artifacts` / `apply` are written back, so name, version, description, comments and unknown keys stay as they are.
 */
import { isMap, isScalar, isSeq, parseDocument, type Document, type YAMLMap, type YAMLSeq } from "yaml";
import { GUARDRAIL_SCHEMA_NAME } from "./guardrailSchemas";

/** The text keys of a step (as OpenSpec names them). */
export const STEP_TEXT_KEYS = ["id", "generates", "description", "template", "instruction"] as const;
export type StepTextKey = (typeof STEP_TEXT_KEYS)[number];

/** One step as the form shows it. Missing keys read as "" / []. */
export interface SchemaStep {
  id: string;
  generates: string;
  description: string;
  template: string;
  instruction: string;
  requires: string[];
}

/** `apply:` as the form shows it. */
export interface SchemaApply {
  requires: string[];
  tracks: string;
  instruction: string;
}

export type StepPatch = Partial<SchemaStep>;
export type ApplyPatch = Partial<SchemaApply>;

/** The steps of a schema, or why the text cannot be read as one. */
export type SchemaStepsRead = { ok: true; steps: SchemaStep[]; apply: SchemaApply | null } | { ok: false; error: string };

const str = (v: unknown): string => (v === undefined || v === null ? "" : String(v));
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.map(str) : v === undefined || v === null ? [] : [str(v)]);

function load(text: string): { doc: Document } | { error: string } {
  const doc = parseDocument(text);
  if (doc.errors.length) return { error: `YAML が読めない: ${doc.errors[0]!.message}` };
  const root = doc.contents;
  if (root !== null && !isMap(root)) return { error: "schema.yaml の一番上が key: value の形でない" };
  const arts = doc.get("artifacts", true);
  if (arts !== undefined && arts !== null && !(isSeq(arts) || (isScalar(arts) && arts.value === null))) return { error: "artifacts が列（- の並び）でない" };
  if (isSeq(arts) && !arts.items.every((it) => isMap(it))) return { error: "artifacts の項目に key: value の形でない物がある" };
  const apply = doc.get("apply", true);
  if (apply !== undefined && apply !== null && !isMap(apply) && !(isScalar(apply) && apply.value === null)) return { error: "apply が key: value の形でない" };
  return { doc };
}

const stepOf = (m: unknown): SchemaStep => {
  const o = (isMap(m) ? (m as YAMLMap).toJSON() : {}) as Record<string, unknown>;
  return {
    id: str(o.id),
    generates: str(o.generates),
    description: str(o.description),
    template: str(o.template),
    instruction: str(o.instruction),
    requires: strList(o.requires),
  };
};

/** Read the steps and `apply` of a schema text. */
export function readSchemaSteps(text: string): SchemaStepsRead {
  const r = load(text);
  if ("error" in r) return { ok: false, error: r.error };
  const arts = r.doc.get("artifacts", true);
  const steps = isSeq(arts) ? arts.items.map(stepOf) : [];
  const ap = r.doc.get("apply", true);
  let apply: SchemaApply | null = null;
  if (isMap(ap)) {
    const o = ap.toJSON() as Record<string, unknown>;
    apply = { requires: strList(o.requires), tracks: str(o.tracks), instruction: str(o.instruction) };
  }
  return { ok: true, steps, apply };
}

function edit(text: string, f: (doc: Document) => void): string {
  const r = load(text);
  if ("error" in r) throw new Error(r.error);
  if (r.doc.contents === null) r.doc.contents = r.doc.createNode({}) as never;
  f(r.doc);
  return r.doc.toString({ flowCollectionPadding: false });
}

function artifactsOf(doc: Document): YAMLSeq {
  const arts = doc.get("artifacts", true);
  if (isSeq(arts)) return arts;
  const seq = doc.createNode([]) as YAMLSeq;
  doc.set("artifacts", seq);
  return seq;
}

/** Set the keys of a map: text "" removes an optional key (id is always kept); requires is a list (flow `[...]` when it was flow or is empty). */
function patchMap(doc: Document, m: YAMLMap, p: Record<string, unknown>, keep: string[]) {
  for (const [k, v] of Object.entries(p)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) {
      const old = m.get(k, true);
      const now = strList((old as { toJSON?: () => unknown } | undefined)?.toJSON?.());
      if (old !== undefined && JSON.stringify(now) === JSON.stringify(v)) continue;
      const seq = doc.createNode(v) as YAMLSeq;
      seq.flow = v.length === 0 || (isSeq(old) && !!old.flow);
      m.set(k, seq);
      continue;
    }
    const s = String(v);
    if (s === "" && !keep.includes(k)) {
      m.delete(k);
      continue;
    }
    if (str(m.get(k)) === s && m.has(k)) continue;
    m.set(k, s);
  }
}

/** Change step `i`. */
export const updateStep = (text: string, i: number, p: StepPatch): string =>
  edit(text, (doc) => {
    const m = artifactsOf(doc).items[i];
    if (!isMap(m)) throw new Error(`step ${i} が無い`);
    patchMap(doc, m, p as Record<string, unknown>, ["id", "generates"]);
  });

/** Add a step at the end (before apply, which is its own key). */
export const addStep = (text: string, step: StepPatch = {}): string =>
  edit(text, (doc) => {
    const full: SchemaStep = { id: "", generates: "", description: "", template: "", instruction: "", requires: [], ...step };
    const m = doc.createNode({}) as YAMLMap;
    patchMap(doc, m, full as unknown as Record<string, unknown>, ["id", "generates"]);
    artifactsOf(doc).items.push(m);
  });

/** Remove step `i`. */
export const removeStep = (text: string, i: number): string =>
  edit(text, (doc) => {
    const seq = artifactsOf(doc);
    if (i < 0 || i >= seq.items.length) throw new Error(`step ${i} が無い`);
    seq.items.splice(i, 1);
  });

/** Move step `i` by `d` (-1 up, +1 down). Out of range: the text as it is. */
export const moveStep = (text: string, i: number, d: -1 | 1): string =>
  edit(text, (doc) => {
    const items = artifactsOf(doc).items;
    const j = i + d;
    if (i < 0 || i >= items.length || j < 0 || j >= items.length) return;
    [items[i], items[j]] = [items[j]!, items[i]!];
  });

/** Change `apply:` (made when missing). It is never removed. */
export const updateApply = (text: string, p: ApplyPatch): string =>
  edit(text, (doc) => {
    let m = doc.get("apply", true);
    if (!isMap(m)) {
      m = doc.createNode({}) as YAMLMap;
      doc.set("apply", m);
    }
    patchMap(doc, m as YAMLMap, p as Record<string, unknown>, []);
  });

/** Problems of the steps shown on the spot (saving is not stopped): ids that are empty / repeated, and requires naming an id not in the steps. */
export function stepProblems(steps: SchemaStep[], apply: SchemaApply | null): string[] {
  const out: string[] = [];
  const ids = new Set<string>();
  steps.forEach((s, i) => {
    if (s.id === "") out.push(`${i + 1} 番目の step に id が無い`);
    else if (ids.has(s.id)) out.push(`step の id が重なっている: ${s.id}`);
    ids.add(s.id);
  });
  for (const s of steps) for (const r of s.requires) if (!ids.has(r)) out.push(`step ${s.id || "（id なし）"} の requires の ${r} は steps に無い`);
  if (apply) for (const r of apply.requires) if (!ids.has(r)) out.push(`apply の requires の ${r} は steps に無い`);
  return out;
}

/** Problem with a new schema name (same rule as the center: packages/center/src/project-settings.ts GUARDRAIL_SCHEMA_NAME), or null. */
export function schemaNameError(name: string, others: string[]): string | null {
  if (!GUARDRAIL_SCHEMA_NAME.test(name)) return `schema の名前は英数字で始まり、英数字と . _ - のみ: ${name || "（空）"}`;
  if (others.includes(name)) return `schema の名前が重なっている: ${name}`;
  return null;
}

/** requires as the form edits it: comma / space separated ids. */
export const requiresText = (r: string[]): string => r.join(", ");
export const requiresOf = (t: string): string[] => t.split(/[\s,]+/).filter((s) => s !== "");
