/** structuredOutput の検証に使う、JSON schema の小さな部分集合（type / enum / const / properties / required / items / additionalProperties:false）。 */
type S = Record<string, unknown>;
const typeOf = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

const SUPPORTED = new Set(["type", "enum", "const", "properties", "required", "items", "additionalProperties"]);
/** 検証に関わらない物。あっても通す。 */
const IGNORED = new Set(["title", "description", "$schema", "$id", "$comment", "default", "examples"]);

/** 対応していない keyword が在れば、その場所と名前を返す（黙って通さない為）。無ければ null。 */
export function findUnsupportedKeyword(schema: unknown, path = "$"): string | null {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema)) return `${path}: schema must be an object`;
  const s = schema as S;
  for (const k of Object.keys(s)) if (!SUPPORTED.has(k) && !IGNORED.has(k)) return `${path}: unsupported keyword "${k}"`;
  if (Object.hasOwn(s, "properties")) {
    const props = s.properties;
    if (typeof props !== "object" || props === null || Array.isArray(props)) return `${path}.properties: must be an object`;
    for (const [k, v] of Object.entries(props)) { const e = findUnsupportedKeyword(v, `${path}.${k}`); if (e) return e; }
  }
  if (Object.hasOwn(s, "items")) { const e = findUnsupportedKeyword(s.items, `${path}[]`); if (e) return e; }
  if (Object.hasOwn(s, "additionalProperties") && typeof s.additionalProperties !== "boolean") return `${path}: additionalProperties must be a boolean`;
  return null;
}

export function validateAgainstSchema(value: unknown, schema: S, path = "$"): string | null {
  const t = schema.type;
  if (t !== undefined) {
    const ts = Array.isArray(t) ? t : [t];
    const actual = typeOf(value);
    if (!ts.some((x) => x === actual || (x === "integer" && Number.isInteger(value)) || (x === "number" && actual === "number"))) return `${path}: expected ${ts.join("|")}`;
  }
  if (Object.hasOwn(schema, "enum") && Array.isArray(schema.enum) && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) return `${path}: not in enum`;
  if (Object.hasOwn(schema, "const") && JSON.stringify(schema.const) !== JSON.stringify(value)) return `${path}: const mismatch`;
  if (typeOf(value) === "object") {
    const o = value as S;
    const props = (Object.hasOwn(schema, "properties") ? schema.properties : {}) as Record<string, S>;
    for (const k of Array.isArray(schema.required) ? (schema.required as string[]) : []) if (!Object.hasOwn(o, k)) return `${path}.${k}: required`;
    for (const [k, v] of Object.entries(o)) {
      if (Object.hasOwn(props, k) && props[k]) { const e = validateAgainstSchema(v, props[k], `${path}.${k}`); if (e) return e; }
      else if (schema.additionalProperties === false) return `${path}.${k}: not allowed`;
    }
  }
  if (Array.isArray(value) && schema.items && typeof schema.items === "object") {
    for (let i = 0; i < value.length; i++) { const e = validateAgainstSchema(value[i], schema.items as S, `${path}[${i}]`); if (e) return e; }
  }
  return null;
}
