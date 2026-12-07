import { Q_SESSION_CHANGES, Q_SESSION_CHANGES_NAMES } from "./graphql-docs";

interface Change { name: string; title?: string | null }

/** A rejected query because the center's schema lacks a requested field (an older center without `SessionChange.title`). */
export const isSchemaRejection = (e: unknown): boolean => {
  const code = (e as { code?: unknown } | null)?.code;
  const message = e instanceof Error ? e.message : String(e);
  return code === "GRAPHQL_VALIDATION_FAILED" || /Cannot query field/i.test(message);
};

/** Ask with `title`; when an older center rejects the field, ask again for the names alone so the changes still list. A null title is dropped. */
export async function fetchSessionChanges<T extends Change>(request: (query: string) => Promise<{ sessionChanges: T[] }>): Promise<T[]> {
  let result: { sessionChanges: T[] };
  try {
    result = await request(Q_SESSION_CHANGES);
  } catch (e) {
    if (!isSchemaRejection(e)) throw e;
    result = await request(Q_SESSION_CHANGES_NAMES);
  }
  return result.sessionChanges.map((c) => {
    const { title, ...rest } = c;
    return (title ? { ...rest, title } : rest) as T;
  });
}
