import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { MAX_BASH_PATHS, MAX_BASH_PATH_LENGTH, getBashWorkspace, runBash } from "./bash";
import { PrepareError, prepareWorkspace } from "./workspace";

export const WORKER_ID_HEADER = "x-bantou-worker-id";

const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], ...(isError ? { isError } : {}) });

const json = (v: unknown, isError = false) => text(JSON.stringify(v), isError);
const fail = (e: unknown) => json({ error: e instanceof Error ? e.message : String(e) }, true);

/**
 * /mcp の 1 リクエストを処理する（stateless、JSON 応答）。
 * 道具は `bash` と `prepare_workspace`。呼び出し元の worker は header の worker_id で判定する（header 無しには載せない）。
 */
export async function handleMcpRequest(req: Request): Promise<Response> {
  const workerId = req.headers.get(WORKER_ID_HEADER) ?? "";
  const server = new McpServer({ name: "bantou", version: "0.2.0" });
  if (workerId) {
    registerBashTool(server, workerId);
    registerPrepareWorkspaceTool(server, workerId);
  }
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(req);
}

function registerBashTool(server: McpServer, workerId: string): void {
  server.registerTool(
    "bash",
    {
      description:
        "Server-guaranteed file operations inside your own path (no shell string). Use it instead of Bash rm to delete temporary things. " +
        "action: 'rm' (only). rm deletes paths relative to your own path (<workspace>/<cap name>/<worker_id>/, your working directory). " +
        "Absolute paths, '..', anything resolving (realpath) outside, your path itself and .git (the worktree's link to the cap's origin) are refused (listed in skipped, not an error). " +
        "Symlinks are never followed: the link itself is removed. A directory needs recursive: true. " +
        "Returns {removed: string[], skipped: [{path, reason}]}.",
      inputSchema: {
        action: z.string().min(1).max(32),
        paths: z.array(z.string().max(MAX_BASH_PATH_LENGTH)).min(1).max(MAX_BASH_PATHS),
        recursive: z.boolean().optional(),
      },
    },
    async (args) => {
      const ws = getBashWorkspace();
      if (!ws) return json({ error: "server が起動中のため受け付けられない" }, true);
      try {
        return json(await runBash(ws, { workerId }, args));
      } catch (e) {
        return fail(e);
      }
    },
  );
}

/** clone する repo の URL の長さの上限。 */
export const MAX_REPO_LENGTH = 2048;

function registerPrepareWorkspaceTool(server: McpServer, workerId: string): void {
  server.registerTool(
    "prepare_workspace",
    {
      description:
        "Prepare your working environment. Call this first, before any other work; do not git clone yourself. " +
        "The server makes your own path (<workspace>/<cap name>/<worker_id>/, your working directory; it must be empty) a git worktree " +
        "of the cap's shared repo (<workspace>/<cap name>/origin/) on a new branch bantou/<worker_id>. " +
        "If the cap has no origin yet, the server clones `repo` (https://, http://, ssh:// URL or user@host:path) or, without `repo`, " +
        "creates an empty repo with one empty commit. An existing origin is used as is (no fetch); a different `repo` is refused. " +
        "Calling again after success changes nothing and returns the same shape. " +
        "Returns {path, branch, origin: 'cloned'|'initialized'|'existing', head}. " +
        "Errors (isError) are {error: kind, message} with kind not_empty, invalid_repo, repo_mismatch, clone_failed or git_failed.",
      inputSchema: {
        repo: z.string().max(MAX_REPO_LENGTH).optional(),
      },
    },
    async (args) => {
      const ws = getBashWorkspace();
      if (!ws) return json({ error: "git_failed", message: "server が起動中のため受け付けられない" }, true);
      try {
        return json(await prepareWorkspace(ws, workerId, args.repo));
      } catch (e) {
        if (e instanceof PrepareError) return json({ error: e.kind, message: e.message }, true);
        return json({ error: "git_failed", message: e instanceof Error ? e.message : String(e) }, true);
      }
    },
  );
}

export interface McpListener {
  /** 実際に bind した port（port 0 の時に実値）。 */
  port: number;
  close(): Promise<void>;
}

/** /mcp 用の HTTP listener。Nitro の h3App を載せる request listener を受ける。 */
export function startMcpListener(
  listener: RequestListener,
  opts: { port: number; bind: string },
): Promise<McpListener> {
  return new Promise((resolve, reject) => {
    const server: Server = createServer(listener);
    server.once("error", reject);
    server.listen({ host: opts.bind, port: opts.port }, () => {
      server.off("error", reject);
      const port = (server.address() as AddressInfo).port;
      resolve({
        port,
        close: () =>
          new Promise<void>((r) => {
            server.close(() => r());
            server.closeAllConnections();
          }),
      });
    });
  });
}
