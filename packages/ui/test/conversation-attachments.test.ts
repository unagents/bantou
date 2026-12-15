import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { addAttached, removeAttached, sendWithAttachments, type PendingAttachment } from "../composables/conversationAttachments";

const a = { id: "a.png", name: "one.png", type: "image/png" };
const b = { id: "b.txt", name: "two.txt", type: "text/plain" };

function fakeSend(result: string) {
  const calls: { session: string; text: string; ids?: string[] }[] = [];
  return { calls, send: async (session: string, text: string, ids?: string[]) => (calls.push({ session, text, ids }), result) };
}

describe("composer attachments (UI9)", () => {
  test("saved ids go with the next sendMessage, and are emptied when it was sent", async () => {
    const list = addAttached([], [a, b]);
    const f = fakeSend("ok");
    const { result, rest } = await sendWithAttachments(f.send, "s", "hi", list);
    assert.equal(result, "ok");
    assert.deepEqual(f.calls, [{ session: "s", text: "hi", ids: ["a.png", "b.txt"] }]);
    assert.deepEqual(rest, []);
  });

  test("a removed attachment is not sent; none left sends no ids", async () => {
    let list: PendingAttachment[] = addAttached([], [a, b]);
    list = removeAttached(list, "a.png");
    const f = fakeSend("ok");
    await sendWithAttachments(f.send, "s", "hi", list);
    assert.deepEqual(f.calls[0]!.ids, ["b.txt"]);
    list = removeAttached(list, "b.txt");
    await sendWithAttachments(f.send, "s", "again", list);
    assert.equal(f.calls[1]!.ids, undefined);
  });

  test("not sent (not_running): the attachments are kept", async () => {
    const list = addAttached([], [a]);
    const { rest } = await sendWithAttachments(fakeSend("not_running").send, "s", "hi", list);
    assert.deepEqual(rest, [{ id: "a.png", name: "one.png" }]);
  });

  test("the same id is added once; no attached adds nothing", () => {
    assert.deepEqual(addAttached(addAttached([], [a]), [a, b]), [
      { id: "a.png", name: "one.png" },
      { id: "b.txt", name: "two.txt" },
    ]);
    assert.deepEqual(addAttached([], undefined), []);
  });
});

import { attachmentImageUrl } from "../composables/conversationAttachments";
describe("attachmentImageUrl (message images)", () => {
  test("web: a saved image id maps to the session's attachments route", () => {
    assert.equal(attachmentImageUrl("talk", { id: "20261215-010101-01.png", mimeType: "image/png" }, true), "/api/sessions/talk/attachments/20261215-010101-01.png");
  });
  test("desktop, non-image, odd names and odd sessions give null (the file name mark is shown)", () => {
    assert.equal(attachmentImageUrl("talk", { id: "a.png" }, false), null);
    assert.equal(attachmentImageUrl("talk", { id: "doc.pdf", mimeType: "application/pdf" }, true), null);
    assert.equal(attachmentImageUrl("talk", { id: "../x.png" }, true), null);
    assert.equal(attachmentImageUrl("talk", { id: "a/b.png" }, true), null);
    assert.equal(attachmentImageUrl("a/b", { id: "a.png" }, true), null);
  });
});
