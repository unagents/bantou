import { getNamedType, isAbstractType, isObjectType, Kind, parse, validate, type GraphQLNamedType, type GraphQLSchema, type SelectionSetNode } from "graphql";
import { buildSchema } from "../../center/src/graphql/schema.js";

// The fake center must not drift from the real one: every document it receives is validated against the center's real GraphQL
// schema, and every field of the data it answers with must exist on the schema's type (and every selected field must be answered).

let schema: GraphQLSchema | undefined;

/** Problems (empty = fine) of `query` and of the `data` the fake answers it with. */
export function checkExchange(query: string, data: unknown, s: GraphQLSchema = (schema ??= buildSchema())): string[] {
  const doc = parse(query);
  const problems = validate(s, doc).map((e) => `document: ${e.message}`);
  if (problems.length) return problems;
  const op = doc.definitions.find((d) => d.kind === Kind.OPERATION_DEFINITION);
  if (op?.kind !== Kind.OPERATION_DEFINITION) return ["no operation"];
  const frags = new Map(doc.definitions.flatMap((d) => (d.kind === Kind.FRAGMENT_DEFINITION ? [[d.name.value, d] as const] : [])));
  const root = op.operation === "query" ? s.getQueryType() : op.operation === "mutation" ? s.getMutationType() : s.getSubscriptionType();
  const fieldsOf = (t: GraphQLNamedType) => (isAbstractType(t) ? s.getPossibleTypes(t) : [t]).flatMap((x) => (isObjectType(x) ? Object.keys(x.getFields()) : []));
  const selected = (set: SelectionSetNode): { key: string; name: string; sub?: SelectionSetNode }[] =>
    set.selections.flatMap((sel) => {
      if (sel.kind === Kind.FIELD) return sel.name.value === "__typename" ? [] : [{ key: sel.alias?.value ?? sel.name.value, name: sel.name.value, sub: sel.selectionSet }];
      if (sel.kind === Kind.INLINE_FRAGMENT) return selected(sel.selectionSet);
      const f = frags.get(sel.name.value);
      return f ? selected(f.selectionSet) : [];
    });
  const walk = (path: string, type: GraphQLNamedType, set: SelectionSetNode | undefined, value: unknown) => {
    if (value === null || value === undefined) return;
    if (Array.isArray(value)) return value.forEach((v, i) => walk(`${path}[${i}]`, type, set, v));
    if (!set) return;
    if (typeof value !== "object") return void problems.push(`${path}: expected an object of ${type.name}`);
    const obj = value as Record<string, unknown>;
    const known = fieldsOf(type);
    const sel = selected(set);
    for (const k of Object.keys(obj)) if (!known.includes(k) && !sel.some((x) => x.key === k)) problems.push(`${path}.${k}: no such field on ${type.name}`);
    for (const x of sel) {
      if (!(x.key in obj)) problems.push(`${path}.${x.key}: selected but not answered`);
      else {
        const f = isObjectType(type) ? type.getFields()[x.name] : undefined;
        const ft = f ? getNamedType(f.type) : s.getPossibleTypes(type as never).map((p) => p.getFields()[x.name]).find(Boolean)?.type;
        if (ft) walk(`${path}.${x.key}`, getNamedType(ft), x.sub, obj[x.key]);
      }
    }
  };
  const d = (data ?? {}) as Record<string, unknown>;
  if (root) walk(op.name?.value ?? op.operation, root, op.selectionSet, d);
  return problems;
}
