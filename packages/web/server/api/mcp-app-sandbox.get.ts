import { defineEventHandler, getRequestHost, setResponseHeader } from "h3";
import { mcpAppSandboxUrlFor } from "../utils/mcp-app-sandbox";

// 画面が App を表示する Sandbox の URL。無ければ null で、画面は App を表示しない（同じ origin では表示しない）。
export default defineEventHandler((event) => {
  setResponseHeader(event, "cache-control", "no-store");
  return { url: mcpAppSandboxUrlFor(getRequestHost(event)) };
});
