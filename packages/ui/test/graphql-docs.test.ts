import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { inputText, sniffImageType, toBase64 } from "../api/attachment-util";
import * as docs from "../api/graphql-docs";
import { dropNulls, SESSION_FIELDS, toRc, toServer, toSession, toSettings, type GqlSession } from "../api/graphql-docs";

const base: GqlSession = {
  name: "a",
  state: "connected",
  sessionUrl: null,
  source: "session",
  lastError: null,
  path: "/w/a",
  contextUsage: null,
  instructions: true,
  activity: "needs_input",
  activityAt: null,
  background: null,
  remote: null,
  auth: "ok",
  loginUrl: null,
  loginError: null,
  sleeping: false,
  inputLocked: false,
};

describe("toSession", () => {
  test("the GraphQL enum needs_input is the screens' needs-input; the others are unchanged", () => {
    assert.equal(toSession(base).activity, "needs-input");
    assert.equal(toSession({ ...base, activity: "working" }).activity, "working");
    assert.equal(toSession({ ...base, activity: null }).activity, null);
  });

  test("remote issue lists that are null become absent, and the null fields of an issue are left out (lastOkAt keeps its null)", () => {
    const s = toSession({
      ...base,
      remote: {
        running: 1,
        waitingReply: 0,
        unreachable: [{ server: "s", remoteId: "r", lastOkAt: null, at: null, kind: null, taskId: null, detail: null }],
        lost: null,
        stopped: [{ server: "s", remoteId: "r", lastOkAt: null, at: "2026-01-01T00:00:00Z", kind: "failed", taskId: "t", detail: null }],
      },
    });
    assert.deepEqual(s.remote, {
      running: 1,
      waitingReply: 0,
      unreachable: [{ server: "s", remoteId: "r", lastOkAt: null }],
      stopped: [{ server: "s", remoteId: "r", lastOkAt: null, at: "2026-01-01T00:00:00Z", kind: "failed", taskId: "t" }],
    });
    assert.equal("lost" in s.remote!, false);
  });

  test("the selection asks for every field of the screens' Session", () => {
    for (const f of Object.keys(base)) assert.ok(SESSION_FIELDS.includes(f), f);
  });
});

describe("conversions", () => {
  test("settings: null (not set) is left out; the open JSON values are kept as they are", () => {
    assert.deepEqual(toSettings({ instructions: null, addDirs: ["/a"], mcpServers: { x: null } } as never), { addDirs: ["/a"], mcpServers: { x: null } });
    assert.deepEqual(dropNulls({ a: null, b: 0, c: "" }), { b: 0, c: "" });
  });

  test("server: lastSeen is last_seen", () => {
    assert.deepEqual(toServer({ name: "n", host: "h", protocol: "2", lastSeen: "t" }), { name: "n", host: "h", protocol: "2", last_seen: "t" });
  });

  test("rc: lastError is absent when null; pid and sessionUrl stay nullable", () => {
    const r = { project: "p", path: "/p", state: "connected" as const, pid: null, sessionUrl: null, restarts: 0, lastError: null };
    assert.deepEqual(toRc(r), { project: "p", path: "/p", state: "connected", pid: null, sessionUrl: null, restarts: 0 });
    assert.equal(toRc({ ...r, lastError: "x" }).lastError, "x");
  });
});

describe("attachment helpers", () => {
  test("image types are told by their first bytes", () => {
    assert.equal(sniffImageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), "image/png");
    assert.equal(sniffImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
    assert.equal(sniffImageType(new TextEncoder().encode("GIF89a..")), "image/gif");
    assert.equal(sniffImageType(new TextEncoder().encode("RIFF\0\0\0\0WEBP")), "image/webp");
    assert.equal(sniffImageType(new TextEncoder().encode("hello world!!")), undefined);
  });

  test("base64 is the standard alphabet, also for a body larger than one chunk", () => {
    assert.equal(toBase64(new TextEncoder().encode("foo")), "Zm9v");
    assert.equal(toBase64(new TextEncoder().encode(" /a b ")), "IC9hIGIg");
    const big = new Uint8Array(0x8000 * 2 + 5).fill(65);
    assert.ok(Buffer.from(toBase64(big), "base64").equals(Buffer.from(big)));
  });

  test("the typed text has one space before and after and no Enter", () => {
    assert.equal(inputText(["/a/1.png"]), " /a/1.png ");
    assert.equal(inputText(["/a/1.png", "/a/2.jpg"]), " /a/1.png /a/2.jpg ");
  });
});

describe("toSession inputLocked", () => {
  test("an answer without inputLocked (an older center, asked again without the field) is false; true stays true", () => {
    const older: Partial<GqlSession> = { ...base };
    delete older.inputLocked;
    assert.equal("inputLocked" in older, false);
    assert.equal(toSession(older as GqlSession).inputLocked, false);
    assert.equal(toSession({ ...base, inputLocked: true }).inputLocked, true);
  });
});

describe("toSession backgroundKnown", () => {
  test("absent (an older center) is known; false stays false", () => {
    const older = { ...base } as Record<string, unknown>;
    delete older.backgroundKnown;
    assert.equal(toSession(older as unknown as GqlSession).backgroundKnown, true);
    assert.equal(toSession({ ...base, backgroundKnown: false } as unknown as GqlSession).backgroundKnown, false);
  });
});

describe("the request detail documents", () => {
  const names = ["Q_SESSION_CHANGES_WITH_ID", "Q_SESSION_REQUEST", "Q_SESSION_REQUEST_ARTIFACT", "M_DELETE_SESSION_REQUEST"] as const;
  // graphql is not a dependency of the screens: the schema check of these documents is the center's graphql-ui-docs test.
  const balanced = (source: string) => {
    let depth = 0;
    for (const c of source) {
      if (c === "{" || c === "(") depth++;
      if (c === "}" || c === ")") depth--;
      if (depth < 0) return false;
    }
    return depth === 0;
  };

  test("are the operations of the design (Decision 9) with its arguments", () => {
    for (const name of names) assert.ok(balanced(docs[name]), name);
    assert.match(docs.Q_SESSION_CHANGES_WITH_ID, /sessionChanges\(session: \$session\) \{ name title status requirementId \}/);
    assert.match(docs.Q_SESSION_REQUEST, /sessionRequest\(session: \$session, id: \$id\)/);
    assert.match(docs.Q_SESSION_REQUEST_ARTIFACT, /\$capability: String\)/);
    assert.match(docs.Q_SESSION_REQUEST_ARTIFACT, /sessionRequestArtifact\(session: \$session, id: \$id, name: \$name, capability: \$capability\)/);
    assert.match(docs.M_DELETE_SESSION_REQUEST, /deleteSessionRequest\(session: \$session, id: \$id\)/);
  });

  test("the detail asks for every field the screen reads (not steps / history, which are always empty)", () => {
    for (const f of ["title", "lane", "project", "kind", "protocol", "tags", "change", "updatedAt", "body", "deletable", "approval { approved approvedAt }", "missingSources"]) {
      assert.ok(docs.Q_SESSION_REQUEST.includes(f), f);
    }
    assert.ok(!/\b(steps|history)\b/.test(docs.Q_SESSION_REQUEST));
  });

  test("the first list document is the one from before requirementId (an older center is asked it next)", () => {
    assert.ok(!/requirementId/.test(docs.Q_SESSION_CHANGES));
  });
});
