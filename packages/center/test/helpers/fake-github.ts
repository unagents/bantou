// GitHub の接続（#225）の test 用の偽の fetch。socket を使わない。呼ばれた要求を記録し、渡された handler の応答を返す。
import type { FetchLike } from "../../src/project-repo/github/index.js";

export interface FakeRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  /** form（OAuth の口）は URLSearchParams、JSON はそのまま読んだ物。 */
  body: string | undefined;
  form: URLSearchParams;
}

export interface FakeGithub {
  fetch: FetchLike;
  requests: FakeRequest[];
}

export const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

export function fakeGithub(handler: (req: FakeRequest, n: number) => Response | Promise<Response>): FakeGithub {
  const requests: FakeRequest[] = [];
  return {
    requests,
    fetch: async (url, init) => {
      const req: FakeRequest = { method: init.method, url, headers: init.headers, body: init.body, form: new URLSearchParams(init.body ?? "") };
      requests.push(req);
      return handler(req, requests.length);
    },
  };
}

/** Error の message・stack と log の行に、秘密の値が 1 つも入っていない事を確かめる材料。 */
export function leaks(texts: string[], secrets: string[]): string[] {
  const found: string[] = [];
  for (const t of texts) for (const s of secrets) if (t.includes(s)) found.push(`${s} in ${t.slice(0, 80)}`);
  return found;
}
