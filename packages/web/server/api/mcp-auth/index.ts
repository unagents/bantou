// `/api/mcp-auth` と `/api/mcp-auth/`: page ではないので、同じ handler が 404 を返す（SPA の画面に落とさない）。
export { default } from "./[...path]";
