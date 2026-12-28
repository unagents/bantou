// Every GraphQL document the screens send (packages/ui/api, composables) is validated against the real Center schema (the SDL of
// packages/center/src/graphql/schema-*.ts), so a document that the Center would reject is found here, not on a real center.
// The documents are read from the sources (template literals and "..." strings starting with query / mutation / subscription; `${NAME}` is
// resolved from the consts of the same file). One that is built from local pieces cannot be read that way: it is checked by calling what
// builds it (`built` below), and the test fails when one is in neither.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, test } from "node:test";

const root = join(import.meta.dirname, "..", "..");
const req = createRequire(join(root, "center", "package.json"));
// graphql is a dependency of packages/center (not of the layers that typecheck this file), so it is loaded from there and typed by hand.
type Gql = {
  buildASTSchema(doc: unknown, opts: { assumeValidSDL: boolean }): unknown;
  parse(text: string): unknown;
  validate(schema: unknown, doc: unknown): readonly Error[];
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const gql = req("graphql") as Gql;

import {
  NAMED_AGENT_FIELDS, NAMED_AGENT_FIELDS_111, NAMED_AGENT_FIELDS_112, NAMED_AGENT_FIELDS_LEGACY, namedAgentDocs,
  SESSION_FIELDS, mCreateSession, mCreateSessionWithAgentId, mWakeSession, M_SET_SESSION_MODEL, M_SET_SESSION_MODEL_INTERRUPT,
  qSessions, S_SESSIONS_CHANGED,
} from "../api/graphql-docs";
import { Q_CONVERSATION_PAGE, Q_CONVERSATION_PAGE_OLD } from "../api/conversation";
import { ALL_SESSION_FIELDS } from "../api/session-fields-util";

const nameOf = (text: string): string => text.match(/^\s*(?:query|mutation|subscription)\s+(\w+)/)?.[1] ?? "";
/** The documents built from local pieces, as they are sent (for this Center and for the older ones: all are still valid on it). */
const built = [
  ...[NAMED_AGENT_FIELDS_LEGACY, NAMED_AGENT_FIELDS_111, NAMED_AGENT_FIELDS_112, NAMED_AGENT_FIELDS].flatMap((f) => Object.values(namedAgentDocs(f))),
  Q_CONVERSATION_PAGE,
  Q_CONVERSATION_PAGE_OLD,
];

async function sdl(): Promise<string> {
  const dir = join(root, "center", "src", "graphql");
  const parts: string[] = [];
  for (const [file, name] of [["schema-types.ts", "typeDefs"], ["schema-query.ts", "queryTypeDefs"], ["schema-mutation.ts", "mutationTypeDefs"], ["schema-subscription.ts", "subscriptionTypeDefs"], ["schema-request.ts", "requestTypeDefs"], ["schema-conversation.ts", "conversationTypeDefs"]] as const) {
    const m = (await import(join(dir, file))) as Record<string, string>;
    const text = m[name];
    assert.equal(typeof text, "string", `${file} exports ${name}`);
    parts.push(text as string);
  }
  return parts.join("\n");
}

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name === "node_modules" ? [] : e.isDirectory() ? walk(join(dir, e.name)) : /\.(ts|vue)$/.test(e.name) ? [join(dir, e.name)] : []));

type Doc = { file: string; text: string };
function collect(): { docs: Doc[]; unchecked: string[] } {
  const docs: Doc[] = built.map((text) => ({ file: "(built)", text }));
  const builtNames = new Set(built.map(nameOf));
  const unchecked: string[] = [];
  const uiDir = join(root, "ui");
  for (const file of [...walk(join(uiDir, "api")), ...walk(join(uiDir, "composables")), ...walk(join(uiDir, "components"))]) {
    const src = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const consts = new Map<string, string>();
    for (const m of src.matchAll(/(?:export\s+)?const\s+(\w+)\s*(?::[^=]+)?=\s*(?:`([^`]*)`|"([^"\n]*)")/g)) consts.set(m[1] as string, (m[2] ?? m[3]) as string);
    const resolve = (t: string, depth = 0): string | null => {
      let bad = false;
      // `${sessionFields(...)}` = the full field set; `${cond ? "a" : ""}` = the optional part included
      const out = t
        .replace(/\$\{\s*sessionFields\([^)]*\)\s*\}/g, SESSION_FIELDS)
        .replace(/\$\{[^{}?]+\?\s*"([^"]*)"\s*:\s*""\s*\}/g, "$1")
        .replace(/\$\{\s*(\w+)\s*\}/g, (_, n: string) => {
        const v = consts.get(n);
        if (v === undefined || depth > 5) {
          bad = true;
          return "";
        }
        return resolve(v, depth + 1) ?? ((bad = true), "");
      });
      return bad ? null : out;
    };
    for (const m of src.matchAll(/`\s*((?:query|mutation|subscription)\b[^`]*)`|"((?:query|mutation|subscription) \w+ ?[({][^"\n]*)"/g)) {
      const body = (m[1] ?? m[2]) as string;
      const r = resolve(body);
      if (r === null && builtNames.has(nameOf(body))) continue;
      if (r === null) unchecked.push(`${file.slice(root.length + 1)}: ${body.slice(0, 60)}`);
      else docs.push({ file: file.slice(root.length + 1), text: r });
    }
  }
  return { docs, unchecked };
}

describe("the screens' documents against the Center's schema", () => {
  test("every query / mutation / subscription is valid", async () => {
    const schema = gql.buildASTSchema(gql.parse(await sdl()), { assumeValidSDL: true });
    const { docs, unchecked } = collect();
    assert.ok(docs.length > 80, `found ${docs.length} documents`);
    const bad: string[] = [];
    for (const d of docs) {
      let errs: readonly Error[];
      try {
        errs = gql.validate(schema, gql.parse(d.text));
      } catch (e) {
        errs = [e as Error];
      }
      if (errs.length) bad.push(`${d.file}: ${d.text.slice(0, 70)}…\n    ${errs.map((e) => e.message).join("\n    ")}`);
    }
    assert.deepEqual(bad, [], `documents the Center would reject:\n${bad.join("\n")}`);
    assert.deepEqual(unchecked, [], "a document that is not checked: add what builds it to `built`");
  });

  test("the remote agent documents are among them, in the Center's shape (session(name), setRemoteAgent returns a list)", () => {
    const names = collect().docs.map((d) => nameOf(d.text));
    for (const n of ["RemoteAgentServers", "SessionRemoteAgents", "SetRemoteAgent", "RemoveRemoteAgent"]) assert.ok(names.includes(n), n);
  });

  test('a document written as "..." is among them too (the model lists, the agent options, sending a message)', () => {
    const names = collect().docs.map((d) => nameOf(d.text));
    for (const n of ["AgentModels", "AgentOptions", "SetSessionModel", "SleepSessionAck", "SendMessage", "AnswerAsk", "NamedAgents", "UpdateNamedAgent", "ConversationPage"]) assert.ok(names.includes(n), n);
  });

  test("the repository documents are among them (the connections, Gitea, the GitHub flow, a session's repository)", () => {
    const names = collect().docs.map((d) => nameOf(d.text));
    for (const n of ["RepoConnections", "RepoConnectionRepos", "ConnectGitea", "DisconnectRepoConnection", "StartGithubConnect", "GithubConnectStatus", "CompleteGithubConnect", "CancelGithubConnect", "GithubInstallations", "GithubInstallationsPlain", "AddGithubInstallations", "SessionRepository", "SessionMigrations", "PublishSessionRepository"]) assert.ok(names.includes(n), n);
  });

  // The documents the former docs-center-schema.test.ts checked, built by calling the document functions (model display, create with a
  // model / agent id, wake, set model, the change notice). Listed by name so that none of them drops out of the check unnoticed.
  test("the model / create / wake / change-notice documents, built from the functions, are valid", async () => {
    const schema = gql.buildASTSchema(gql.parse(await sdl()), { assumeValidSDL: true });
    const f = ALL_SESSION_FIELDS;
    const docs: Record<string, string> = {
      "qSessions": qSessions(f),
      "mCreateSessionWithAgentId(true)": mCreateSessionWithAgentId(f, true),
      "mCreateSessionWithAgentId(false)": mCreateSessionWithAgentId(f, false),
      "mCreateSession(true)": mCreateSession(f, true),
      "mCreateSession(repository)": mCreateSession(f, false, true),
      "mCreateSessionWithAgentId(model, repository)": mCreateSessionWithAgentId(f, true, true),
      "mCreateSessionWithAgentId(repository)": mCreateSessionWithAgentId(f, false, true),
      "mWakeSession": mWakeSession(f),
      "M_SET_SESSION_MODEL": M_SET_SESSION_MODEL,
      "M_SET_SESSION_MODEL_INTERRUPT": M_SET_SESSION_MODEL_INTERRUPT,
      "S_SESSIONS_CHANGED": S_SESSIONS_CHANGED,
    };
    assert.deepEqual(Object.keys(docs), [
      "qSessions", "mCreateSessionWithAgentId(true)", "mCreateSessionWithAgentId(false)", "mCreateSession(true)",
      "mCreateSession(repository)", "mCreateSessionWithAgentId(model, repository)", "mCreateSessionWithAgentId(repository)",
      "mWakeSession", "M_SET_SESSION_MODEL", "M_SET_SESSION_MODEL_INTERRUPT", "S_SESSIONS_CHANGED",
    ]);
    for (const [name, d] of Object.entries(docs)) assert.deepEqual(gql.validate(schema, gql.parse(d)).map((e) => e.message), [], name);
  });
});
