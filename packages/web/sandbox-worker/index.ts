import proxyHtml from "../../ui/mcp-app/sandbox-proxy.html" with { type: "text" };
import { createSandboxWorker } from "./worker";

// build（scripts/build-sandbox-worker.ts）が、検査済みの値に置き換える
declare const SANDBOX_URL: string;
declare const PARENT_ORIGIN: string;

export default createSandboxWorker({ url: SANDBOX_URL, parentOrigin: PARENT_ORIGIN }, proxyHtml);
