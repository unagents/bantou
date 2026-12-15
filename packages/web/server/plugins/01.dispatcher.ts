import { defineNitroPlugin } from "nitropack/runtime";
import { Agent, setGlobalDispatcher } from "undici";

// center への fetch の接続 pool に上限と timeout を置く。購読は長く続くので bodyTimeout は無効（代わりに relay-stream の 60 秒の無音の見張り）。
export default defineNitroPlugin(() => {
  setGlobalDispatcher(
    new Agent({
      connections: 320, // 購読の全体上限 256 + query・添付の余裕
      pipelining: 1,
      connectTimeout: 10_000,
      headersTimeout: 30_000,
      bodyTimeout: 0,
      keepAliveTimeout: 10_000,
      keepAliveMaxTimeout: 30_000,
    }),
  );
});
