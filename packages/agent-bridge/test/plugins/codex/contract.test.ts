// 1 つの codex plugin を、両方の mode で、ダミーを挟まずに契約 test に通す（偽の app-server）。
import { fileURLToPath } from "node:url";
import { runContractSuite } from "@agent-hand/bantou-agent-bridge/runtime/testing";
import { createCodexPlugin } from "../../../src/plugins/codex/index.ts";

const FAKE = fileURLToPath(new URL("./fixtures/fake-interactive-app-server.mjs", import.meta.url));
runContractSuite("codex plugin (fake app-server, both modes)", () => createCodexPlugin({ codexPath: process.execPath, prefixArgs: [FAKE], rpcTimeoutMs: 1500 }));
