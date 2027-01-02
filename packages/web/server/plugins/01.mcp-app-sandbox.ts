import { defineNitroPlugin } from "nitropack/runtime";
import { mcpAppSandboxConfig } from "../utils/config/web-config";
import { startMcpAppSandbox, useExternalMcpAppSandbox } from "../utils/mcp-app-sandbox";

// MCP Apps の Sandbox を、Web とは別の port で待ち受ける。`external: true` なら待ち受けず、URL だけを画面へ渡す。設定が無い時は待ち受けず、App は表示されない。
// 設定が誤っている時も待ち受けない（守りが全要求を 500 で拒む）。
export default defineNitroPlugin((nitro) => {
  let config;
  try {
    config = mcpAppSandboxConfig();
  } catch (e) {
    console.error(`[mcp-app-sandbox] 設定が誤っているので待ち受けない: ${e instanceof Error ? e.message : "unknown"}`);
    return;
  }
  if (!config) return;
  if (config.port === undefined) return useExternalMcpAppSandbox(config);
  const started = startMcpAppSandbox({ ...config, port: config.port });
  started.catch((e: unknown) => console.error(`[mcp-app-sandbox] 始められない: ${e instanceof Error ? e.message : "unknown"}`));
  nitro.hooks.hook("close", async () => void (await started.catch(() => undefined))?.close());
});
