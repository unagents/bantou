import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// 公開済みの Superbash v0.7.4（commit 4c394623b765ebc2e0c83ce0886f203073fc638f）の MCP Apps の宣言と結果の写し。
// 元: packages/superbash/src/mcp/apps.rs と server.rs の list_tools。画面に関わる物だけで、description は省く。
// 一覧の command と登録の結果は合成で、Superbash の server（Rust）は動かさない。
const REGISTER = "ui://superbash/register";
const SETTINGS = "ui://superbash/settings";
const MIME = "text/html;profile=mcp-app";
const STEP = `${REGISTER}?step=s1`;
export const SUPERBASH = { REGISTER, SETTINGS, STEP, screen: `${REGISTER}?command=probe` };

const obj = (properties: Record<string, unknown>, required?: string[]) => ({ type: "object", properties, ...(required ? { required } : {}), additionalProperties: false });
const str = { type: "string" };
const appOnly = { ui: { resourceUri: REGISTER, visibility: ["app"] } };
export const SUPERBASH_TOOLS = [
  // server の本来の道具（command の実行）。画面の宣言は無い
  { name: "superbash", inputSchema: { type: "object" } },
  { name: "tools_list", inputSchema: obj({}) },
  { name: "register_tool", inputSchema: obj({ command: str }, ["command"]), _meta: { ui: { resourceUri: REGISTER }, "ui/resourceUri": REGISTER } },
  { name: "register_submit", inputSchema: obj({ uri: str, registrationId: str, stepId: str, values: { type: "object", additionalProperties: true } }, ["values"]), _meta: appOnly },
  { name: "open_settings", inputSchema: obj({}), _meta: { ui: { resourceUri: SETTINGS, entrypoints: [{ type: "global" }] }, "ui/resourceUri": SETTINGS } },
  { name: "register_status", inputSchema: obj({ registrationId: str }, ["registrationId"]), _meta: appOnly },
  { name: "register_cancel", inputSchema: obj({ registrationId: str }, ["registrationId"]), _meta: appOnly },
];

const LIST = { tools: [{ name: "probe", description: null, available: true, unavailable_reason: null, credentialStatus: "unregistered" }] };
export function superbashCall(name: string, args: Record<string, unknown>, formUrl?: string): unknown {
  const ok = (structuredContent: unknown, more: unknown[] = []) => ({ content: [{ type: "text", text: JSON.stringify(structuredContent) }, ...more], structuredContent, isError: false });
  if (name === "open_settings") return ok(LIST, [{ type: "resource_link", uri: REGISTER, name: "superbash-register", description: "登録画面を表示する共通 App（MCP Apps）", mimeType: MIME }]);
  if (name === "register_submit") return ok((args.values as Record<string, unknown> | undefined)?.target === "auth" ? { registrationId: "r1", status: "waiting", action: { type: "open", url: formUrl } } : args.stepId ? { registrationId: "r1", status: "waiting" } : { registrationId: "r1", status: "input_required", uri: STEP, stepId: "s1" });
  if (name === "register_status") return ok({ registrationId: "r1", status: "completed" });
  if (name === "register_cancel") return ok({ registrationId: "r1", status: "cancelled" });
  return ok({});
}

/** apps.rs の screen_html・step_html の形（欄 1 つ）。 */
const screen = (title: string, field: string) =>
  `<!doctype html>\n<html lang="ja">\n<head>\n<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">\n<title>${title}</title>\n</head>\n<body>\n<h1 id="title">${title}</h1>\n<form id="fields" autocomplete="off" data-submit="1">\n<div class="field">\n<label for="field-0">${field}</label>\n<input id="field-0" name="${field}" type="text" required>\n</div>\n</form>\n</body>\n</html>\n`;

const DIGESTS: Record<string, string> = {
  "register.js": "409c7b939e3ee6885b7d4336c32988510ca9897d87d0b47a6801b23c63ba1944",
  "settings.html": "2d3548442de1e5aab72e1f216daabd7cded56f30fc97d809f9d8819306361c27",
  "settings.js": "8c9bfa7c2471a144fef97e55067b0887dc8b1890fa08b2c39036149d1e55a2f7",
  "vendor/ext-apps-app-with-deps.js": "be6f5bafeff83ef89d8722df37714f462e87704cd9ed9ea01e9cb289ae40b3f2",
};

/** v0.7.4 の packages/superbash/mcp-app（dir）から、apps.rs の build_settings_html と同じ手順で設定の page を組む。file は hash で確かめる。 */
export function superbashSettingsHtml(dir: string): string {
  const src = (f: string) => {
    const b = readFileSync(join(dir, f));
    if (createHash("sha256").update(b).digest("hex") !== DIGESTS[f]) throw new Error(`v0.7.4 の file でない: ${f}`);
    return b.toString("utf8");
  };
  const all = src("vendor/ext-apps-app-with-deps.js");
  const start = all.lastIndexOf("export{");
  const end = all.indexOf("}", start) + 1;
  const names = all.slice(start + "export{".length, end - 1).split(",").map((s) => s.trim());
  const named = (pub: string) => names.find((n) => n === pub || n.endsWith(` as ${pub}`))!.replace(` as ${pub}`, "");
  const bindings = `const SuperbashBaseApp = ${named("App")};\nconst SuperbashSdkTheme = { applyDocumentTheme: ${named("applyDocumentTheme")}, applyHostStyleVariables: ${named("applyHostStyleVariables")} };\n`;
  const js = src("register.js").replaceAll("__SUPERBASH_VERSION__", "0.7.4");
  const module = `${all.slice(0, start)}${all.slice(end)}\n{\n${bindings}${src("settings.js")}\n{\n${js}}\n}\n`;
  return src("settings.html").replaceAll("__SUPERBASH_APP_MODULE__", () => module);
}

export const superbashRead = (uri: string, settingsHtml: string): string => (uri === SETTINGS ? settingsHtml : uri === STEP ? screen("追加の入力", "code") : screen("probe の登録", "target"));
