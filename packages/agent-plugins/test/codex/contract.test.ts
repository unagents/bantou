// 1 つの codex plugin を、両方の mode で、ダミーを挟まずに契約 test に通す（偽の app-server）。
import { fileURLToPath } from "node:url";
import { runContractSuite } from "@agent-hand/bantou-agent-runtime/testing";
import { createCodexPlugin } from "../../src/codex/index.js";

const FAKE = fileURLToPath(new URL("./fixtures/fake-interactive-app-server.mjs", import.meta.url));
runContractSuite("codex plugin (fake app-server, both modes)", () => createCodexPlugin({ codexPath: process.execPath, prefixArgs: [FAKE], rpcTimeoutMs: 1500 }));
