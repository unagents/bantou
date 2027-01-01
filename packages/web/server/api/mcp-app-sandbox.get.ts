import { defineEventHandler, getQuery, getRequestHost, setResponseHeaders } from "h3";
import proxyHtml from "../../../ui/mcp-app/sandbox-proxy.html";
import { mcpAppSandboxPolicy } from "../utils/mcp-app-sandbox";

// MCP Apps の Sandbox の proxy の page（desktop と同じ file）。守りの内側に在り、opaque origin で動く。
export default defineEventHandler((event) => {
  setResponseHeaders(event, {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": mcpAppSandboxPolicy(getQuery(event).csp, getRequestHost(event)),
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cache-control": "no-store",
  });
  return proxyHtml;
});
