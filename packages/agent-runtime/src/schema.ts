/** structuredOutput の検証に使う、JSON schema の小さな部分集合（type / enum / const / properties / required / items / additionalProperties:false）。 */
type S = Record<string, unknown>;
const typeOf = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

export function validateAgainstSchema(value: unknown, schema: S, path = "$"): string | null {
  const t = schema.type;
  if (t !== undefined) {
    const ts = Array.isArray(t) ? t : [t];
    const actual = typeOf(value);
    if (!ts.some((x) => x === actual || (x === "integer" && Number.isInteger(value)) || (x === "number" && actual === "number"))) return `${path}: expected ${ts.join("|")}`;
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) return `${path}: not in enum`;
  if ("const" in schema && JSON.stringify(schema.const) !== JSON.stringify(value)) return `${path}: const mismatch`;
  if (typeOf(value) === "object") {
    const o = value as S;
    const props = (schema.properties ?? {}) as Record<string, S>;
    for (const k of Array.isArray(schema.required) ? (schema.required as string[]) : []) if (!(k in o)) return `${path}.${k}: required`;
    for (const [k, v] of Object.entries(o)) {
      if (props[k]) { const e = validateAgainstSchema(v, props[k], `${path}.${k}`); if (e) return e; }
      else if (schema.additionalProperties === false) return `${path}.${k}: not allowed`;
    }
  }
  if (Array.isArray(value) && schema.items && typeof schema.items === "object") {
    for (let i = 0; i < value.length; i++) { const e = validateAgainstSchema(value[i], schema.items as S, `${path}[${i}]`); if (e) return e; }
  }
  return null;
}
