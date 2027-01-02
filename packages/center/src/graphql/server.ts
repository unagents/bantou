import type { IncomingMessage, ServerResponse } from "node:http";
import { GraphQLError } from "graphql";
import { createYoga, useExecutionCancellation } from "graphql-yoga";
import { clientIdentityOf } from "../client-identity.js";
import { GRAPHQL_PATH } from "../http.js";
import { LAUNCHER_HEADER, launcherMatches } from "../launcher.js";
import type { Logger } from "../log.js";
import { WEB_ORIGIN_HEADER, WEB_SUBJECT_HEADER, webOriginOf, webSubjectOf } from "../mcp-app-settings.js";
import type { GraphqlContext, GraphqlServices } from "./context.js";
import { buildSchema } from "./schema.js";

/** http.ts が認証（今は Bearer）を済ませた後に呼ぶ、node:http の handler。 */
export type GraphqlHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

/** resolver が投げた GraphQLError そのもの（想定外の Error を包んだ物ではない）か。 */
function isOriginalGraphQLError(error: unknown): boolean {
  if (!(error instanceof Error) || error.name !== "GraphQLError") return false;
  const inner = (error as GraphQLError).originalError;
  return inner == null ? true : isOriginalGraphQLError(inner);
}

/**
 * GraphQL の endpoint（graphql-yoga。query・mutation は HTTP、subscription は SSE。設計書 #1 案 A）。
 * 静的 import にする（cli.ts の注記: bun build --compile で動的 import は依存を遅延初期化に包んで落ちる）。
 */
export function createGraphqlHandler(services: GraphqlServices, log: Logger, opts: { launcherKey?: string } = {}): GraphqlHandler {
  const yoga = createYoga<{ req: IncomingMessage; res: ServerResponse }, GraphqlContext>({
    schema: buildSchema(),
    graphqlEndpoint: GRAPHQL_PATH,
    // 画面は無い。GraphiQL・landing page は出さない
    graphiql: false,
    landingPage: false,
    // client が切った（request の signal が abort した）時に、実行中の operation を止める
    plugins: [useExecutionCancellation()],
    // token の検査は http.ts が済ませている。起動元かどうかは /mcp と同じ鍵の比較（launcher.ts）
    context: ({ req }) => {
      const client = clientIdentityOf(req);
      // 不正な値（null）を「無い」と取り違えない
      const webSubject = webSubjectOf(req.headers[WEB_SUBJECT_HEADER]);
      const webOrigin = webOriginOf(req.headers[WEB_ORIGIN_HEADER]);
      return { services, launcher: launcherMatches(req.headers[LAUNCHER_HEADER], opts.launcherKey), ...(client ? { client } : {}), ...(webSubject !== undefined ? { webSubject } : {}), ...(webOrigin !== undefined ? { webOrigin } : {}) };
    },
    // yoga 自身の log は使わない（console に出る）。想定外の error は mask する時に center の log へ残す
    logging: false,
    maskedErrors: {
      maskError: (error, message) => {
        // 変数の型の誤りの文（graphql-js）は渡された値そのものを含む（貼り付けの値が object・list に包まれた時に漏れる）。値を落として作り直す
        if (error instanceof GraphQLError && /^Variable "\$[A-Za-z_]\w*" (?:has|got) invalid value/.test(error.message)) {
          const name = /^Variable "(\$[A-Za-z_]\w*)"/.exec(error.message)?.[1] ?? "$?";
          return new GraphQLError(`変数 ${name} の値の型が違う（値は文に出さない）`, { extensions: { code: "BAD_USER_INPUT" } });
        }
        // resolver が意図して投げた GraphQLError（入力の誤り BAD_USER_INPUT・service の失敗 OPERATION_FAILED・NOT_FOUND など）はそのまま client へ返す
        if (isOriginalGraphQLError(error)) return error as Error;
        log(`graphql error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
        return new GraphQLError(message, { extensions: { code: "INTERNAL_SERVER_ERROR" } });
      },
    },
  });
  return async (req, res) => {
    let response: Response;
    try {
      response = await yoga.handleNodeRequestAndResponse(req, res, { req, res });
    } catch (e) {
      // yoga の requestListener と同じ扱い（handler の外へ投げられた物は error.status があればそれ、無ければ 500）
      log(`graphql handler error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      const status = (e as { status?: unknown } | null)?.status;
      response = new Response(e instanceof Error ? (e.stack ?? e.message) : String(e), {
        status: typeof status === "number" && status >= 200 && status <= 599 ? status : 500,
      });
    }
    await sendResponse(req, res, response);
  };
}

/**
 * yoga の Response を node:http の res へ書き出す。yoga(req, res)（@whatwg-node/server の sendNodeResponse）の代わり。
 * 訳: bun で固めた center では、client が切っても sendNodeResponse の pump が切断を見ず、書けない時に 'drain' を
 * 永久に待つ（bun は切断後の res に 'drain' を出さない）。SSE の stream の cancel() が呼ばれず、subscription の
 * 購読（listen() の buffer と core・events の listener）が外れないまま積もった。
 * ここでは res の close（と req の error）で必ず reader.cancel() し、書けない時の待ちも close で抜ける。
 */
async function sendResponse(req: IncomingMessage, res: ServerResponse, response: Response): Promise<void> {
  const body = response.body;
  if (res.destroyed || res.writableEnded) {
    await body?.cancel().catch(() => {});
    return;
  }
  // 見出しは sendNodeResponse と同じ（set-cookie は複数を 1 度に）
  let cookiesSet = false;
  response.headers.forEach((value, key) => {
    if (key === "set-cookie") {
      if (cookiesSet) return;
      cookiesSet = true;
      const cookies = response.headers.getSetCookie?.();
      if (cookies) {
        res.setHeader("set-cookie", cookies);
        return;
      }
    }
    res.setHeader(key, value);
  });
  res.writeHead(response.status, response.statusText);
  if (body == null) {
    res.end();
    return;
  }
  // 長く開く stream（SSE）を socket の timeout で切らない（sendNodeResponse の configureSocket と同じ）
  req.socket?.setTimeout?.(0);
  req.socket?.setNoDelay?.(true);
  req.socket?.setKeepAlive?.(true);
  const reader = body.getReader();
  let closed = false;
  let wake: (() => void) | null = null;
  const onClose = () => {
    if (closed) return;
    closed = true;
    wake?.();
    // 読みかけの read() は done で返り、yoga の SSE の stream の cancel() → 購読の return() が呼ばれる
    reader.cancel().catch(() => {});
  };
  res.once("close", onClose);
  req.once("error", onClose);
  const write = (chunk: Uint8Array) =>
    new Promise<void>((resolve) => {
      if (closed || res.write(chunk)) return resolve();
      const done = () => {
        res.off("drain", done);
        wake = null;
        resolve();
      };
      wake = done;
      res.once("drain", done);
    });
  try {
    for (;;) {
      const r = await reader.read();
      if (r.done || closed) break;
      await write(r.value);
      if (closed) break;
    }
    if (!closed) res.end();
  } catch (e) {
    // body の失敗: client の socket を閉じる（sendNodeResponse と同じ）
    if (!res.destroyed) res.destroy(e instanceof Error ? e : undefined);
    reader.cancel().catch(() => {});
  } finally {
    res.off("close", onClose);
    req.off("error", onClose);
  }
}
