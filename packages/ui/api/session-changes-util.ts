import { Q_SESSION_CHANGES, Q_SESSION_CHANGES_NAMES, Q_SESSION_CHANGES_NO_STATUS } from "./graphql-docs";

/** The change statuses the tiles show (the values OpenSpec derives per requirement, combined by the center). */
export const CHANGE_STATUSES = ["todo", "plan", "doing", "done"] as const;
export type ChangeStatus = (typeof CHANGE_STATUSES)[number];
export const isChangeStatus = (value: unknown): value is ChangeStatus => (CHANGE_STATUSES as readonly unknown[]).includes(value);

interface Change { name: string; title?: string | null; status?: string | null }

/** A rejected query because the center's schema lacks a requested field (an older center without `SessionChange.title`). */
export const isSchemaRejection = (e: unknown): boolean => {
  const code = (e as { code?: unknown } | null)?.code;
  const message = e instanceof Error ? e.message : String(e);
  return code === "GRAPHQL_VALIDATION_FAILED" || /Cannot query field/i.test(message);
};

const mentionsField = (e: unknown, field: string): boolean =>
  new RegExp(`"${field}"`).test(e instanceof Error ? e.message : String(e));

/**
 * Ask with `title` and `status`; when an older center rejects a field, ask again without it so the changes still list:
 * a center without `status` is asked for `name title`, a center without `title` (it has no `status` either) for the names alone.
 * A null title is dropped; a null or unknown status is dropped (the tile shows no badge).
 */
export async function fetchSessionChanges<T extends Change>(request: (query: string) => Promise<{ sessionChanges: T[] }>): Promise<T[]> {
  let result: { sessionChanges: T[] };
  try {
    result = await request(Q_SESSION_CHANGES);
  } catch (e) {
    if (!isSchemaRejection(e)) throw e;
    if (mentionsField(e, "title")) {
      result = await request(Q_SESSION_CHANGES_NAMES);
    } else {
      try {
        result = await request(Q_SESSION_CHANGES_NO_STATUS);
      } catch (e2) {
        if (!isSchemaRejection(e2)) throw e2;
        result = await request(Q_SESSION_CHANGES_NAMES);
      }
    }
  }
  return result.sessionChanges.map((c) => {
    const { title, status, ...rest } = c;
    return { ...rest, ...(title ? { title } : {}), ...(isChangeStatus(status) ? { status } : {}) } as T;
  });
}
