/** 配布元（source）。npm 形式か GitHub/Gitea の repo Release だけ。browser でも読める。 */
import { type Problems, type Validated, done, obj, rejectUnknown } from "./common.ts";

export const NPM_REGISTRIES = ["npmjs", "github-packages", "gitea-packages"] as const;
export type NpmRegistry = (typeof NPM_REGISTRIES)[number];
export const RELEASE_PROVIDERS = ["github", "gitea"] as const;
export type ReleaseProvider = (typeof RELEASE_PROVIDERS)[number];

export type NpmSource = { type: "npm"; registry: NpmRegistry; /** gitea-packages のみ必須（host 名だけ）。 */ host?: string; package: string };
export type ReleaseSource = { type: "release"; provider: ReleaseProvider; /** gitea のみ必須（host 名だけ）。 */ host?: string; repo: string; tagPrefix: "v" | "" };
export type PluginSource = NpmSource | ReleaseSource;

const HOST_RE = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/;
const SCOPED_PKG_RE = /^@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/;
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

const FORBIDDEN: Record<string, string> = {
  url: "arbitrary URL is not allowed", registryUrl: "arbitrary URL is not allowed", tarball: "arbitrary URL is not allowed", downloadUrl: "arbitrary URL is not allowed",
  branch: "branch is not allowed", ref: "branch/ref is not allowed", sha: "source ref is not allowed", commit: "source ref is not allowed",
  archive: "source archive is not allowed", sourceArchive: "source archive is not allowed", zipball: "source archive is not allowed",
};

function host(v: unknown, required: boolean, path: string, p: Problems): string | undefined {
  if (v === undefined) {
    if (required) p.push(`${path}: host is required`);
    return undefined;
  }
  if (!required) p.push(`${path}: host is only allowed for gitea`);
  if (typeof v !== "string") {
    p.push(`${path}: must be a string`);
    return undefined;
  }
  const h = v.trim().toLowerCase();
  if (!HOST_RE.test(h)) p.push(`${path}: must be a bare host name (no scheme, path or credentials)`);
  return h;
}

/** 検証と正規化を同時に行う（冪等: normalize(normalize(x)) == normalize(x)）。 */
export function normalizeSource(input: unknown): Validated<PluginSource> {
  const p: Problems = [];
  const o = obj(input, "source", p);
  if (!o) return done(null as never, p);
  for (const k of Object.keys(o)) if (Object.hasOwn(FORBIDDEN, k)) p.push(`source.${k}: ${FORBIDDEN[k]}`);
  let out: PluginSource | null = null;
  if (o.type === "npm") {
    rejectUnknown(Object.fromEntries(Object.entries(o).filter(([k]) => !Object.hasOwn(FORBIDDEN, k))), ["type", "registry", "host", "package"], "source", p);
    const registry = (NPM_REGISTRIES as readonly string[]).includes(o.registry as string) ? (o.registry as NpmRegistry) : (p.push("source.registry: must be npmjs, github-packages or gitea-packages"), null);
    const pkg = typeof o.package === "string" ? o.package.trim().toLowerCase() : "";
    if (!SCOPED_PKG_RE.test(pkg)) p.push("source.package: must be an explicit scoped package (@scope/name)");
    if (registry) {
      const h = host(o.host, registry === "gitea-packages", "source.host", p);
      out = { type: "npm", registry, ...(h ? { host: h } : {}), package: pkg };
    }
  } else if (o.type === "release") {
    rejectUnknown(Object.fromEntries(Object.entries(o).filter(([k]) => !Object.hasOwn(FORBIDDEN, k))), ["type", "provider", "host", "repo", "tagPrefix"], "source", p);
    const provider = (RELEASE_PROVIDERS as readonly string[]).includes(o.provider as string) ? (o.provider as ReleaseProvider) : (p.push("source.provider: must be github or gitea"), null);
    const repo = typeof o.repo === "string" ? o.repo.trim() : "";
    if (!REPO_RE.test(repo)) p.push("source.repo: must be owner/name");
    const tp = o.tagPrefix === undefined ? "v" : o.tagPrefix;
    if (tp !== "v" && tp !== "") p.push('source.tagPrefix: must be "v" or ""');
    if (provider) {
      const h = host(o.host, provider === "gitea", "source.host", p);
      out = { type: "release", provider, ...(h ? { host: h } : {}), repo: repo.toLowerCase(), tagPrefix: tp === "" ? "" : "v" };
    }
  } else p.push("source.type: must be npm or release");
  return done(out as PluginSource, p);
}

/** 同一の配布元か（正規化済み同士）。 */
export const sourcesEqual = (a: PluginSource, b: PluginSource): boolean => JSON.stringify(a) === JSON.stringify(b);
