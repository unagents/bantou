import { defineNitroPlugin } from "nitropack/runtime";
import { mcpAppSandboxConfig } from "../utils/config/web-config";
import { startMcpAppSandbox } from "../utils/mcp-app-sandbox";

// MCP Apps の Sandbox を、Web とは別の port で待ち受ける。設定が無い・誤っている時は待ち受けず、App は表示されない。
export default defineNitroPlugin((nitro) => {
  let config;
  try {
    config = mcpAppSandboxConfig();
  } catch (e) {
    console.error(`[mcp-app-sandbox] 設定が誤っているので待ち受けない: ${e instanceof Error ? e.message : "unknown"}`);
    return;
  }
  if (!config) return;
  const started = startMcpAppSandbox(config);
  started.catch((e: unknown) => console.error(`[mcp-app-sandbox] 始められない: ${e instanceof Error ? e.message : "unknown"}`));
  nitro.hooks.hook("close", async () => void (await started.catch(() => undefined))?.close());
});
