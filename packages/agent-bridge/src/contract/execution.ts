/** 型付き execution。秘密値・任意のシェル・env・任意の実行パスは載せない。browser でも読める。 */
import { type Problems, type Validated, isForbiddenEntryKey, isSecretKey, SECRET_VALUE_RE, done, obj, rejectUnknown } from "./common.ts";
import { type PluginManifestV1, type SettingValue, SETTINGS_SCHEMA_VERSION, settingValueProblem } from "./manifest-v1.ts";

export const EXECUTION_MODES = ["interactive", "worker"] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];
export const STARTUP_TIMEOUT_MIN_MS = 1000;
export const STARTUP_TIMEOUT_MAX_MS = 600_000;

export type Execution = {
  modes: ExecutionMode[];
  startupTimeoutMs: number;
  settingsSchemaVersion: typeof SETTINGS_SCHEMA_VERSION;
  /** 配布物の設定スキーマに従う非秘密の確定値。 */
  settings: Record<string, SettingValue>;
};

const DANGEROUS: Record<string, string> = {
  shell: "arbitrary shell is not allowed", command: "arbitrary shell/command is not allowed", cmd: "arbitrary shell/command is not allowed", script: "arbitrary shell is not allowed", args: "arbitrary command line is not allowed",
  env: "direct env injection is not allowed", environment: "direct env injection is not allowed",
  path: "arbitrary execution path is not allowed", executable: "arbitrary execution path is not allowed", entrypoint: "arbitrary execution path is not allowed", cwd: "arbitrary execution path is not allowed", bin: "arbitrary execution path is not allowed",
  secrets: "secret values are not allowed", secret: "secret values are not allowed", token: "secret values are not allowed", apiKey: "secret values are not allowed", credentials: "secret values are not allowed",
};

export function validateExecution(input: unknown, path = "execution"): Validated<Execution> {
  const p: Problems = [];
  const o = obj(input, path, p);
  if (!o) return done(null as never, p);
  for (const k of Object.keys(o)) if (Object.hasOwn(DANGEROUS, k)) p.push(`${path}.${k}: ${DANGEROUS[k]}`);
  rejectUnknown(Object.fromEntries(Object.entries(o).filter(([k]) => !Object.hasOwn(DANGEROUS, k))), ["modes", "startupTimeoutMs", "settingsSchemaVersion", "settings"], path, p);

  const modes: ExecutionMode[] = [];
  if (!Array.isArray(o.modes) || o.modes.length === 0) p.push(`${path}.modes: must be a non-empty array`);
  else {
    for (const m of o.modes) {
      if (!(EXECUTION_MODES as readonly string[]).includes(m as string)) p.push(`${path}.modes: unknown mode ${String(m)}`);
      else if (modes.includes(m as ExecutionMode)) p.push(`${path}.modes: duplicate mode ${String(m)}`);
      else modes.push(m as ExecutionMode);
    }
  }
  const t = o.startupTimeoutMs;
  if (typeof t !== "number" || !Number.isInteger(t) || t < STARTUP_TIMEOUT_MIN_MS || t > STARTUP_TIMEOUT_MAX_MS) p.push(`${path}.startupTimeoutMs: integer ${STARTUP_TIMEOUT_MIN_MS}..${STARTUP_TIMEOUT_MAX_MS} required`);
  if (o.settingsSchemaVersion !== SETTINGS_SCHEMA_VERSION) p.push(`${path}.settingsSchemaVersion: unsupported settings schema version (supported: ${SETTINGS_SCHEMA_VERSION})`);

  const settings: Record<string, SettingValue> = {};
  if (o.settings !== undefined) {
    const so = obj(o.settings, `${path}.settings`, p);
    if (so) for (const [k, v] of Object.entries(so)) {
      if (isForbiddenEntryKey(k)) p.push(`${path}.settings.${k}: this name is not allowed (arbitrary env/shell/path/auth)`);
      else if (isSecretKey(k)) p.push(`${path}.settings.${k}: secret-like names are not allowed`);
      else if (typeof v === "string" && SECRET_VALUE_RE.test(v)) p.push(`${path}.settings.${k}: value looks like a secret`);
      else if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") p.push(`${path}.settings.${k}: must be string, number or boolean`);
      else settings[k] = v;
    }
  }
  return done({ modes: [...modes].sort(), startupTimeoutMs: t as number, settingsSchemaVersion: SETTINGS_SCHEMA_VERSION, settings: sortKeys(settings) }, p);
}

const sortKeys = <T>(r: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(r).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/** execution の確定値が配布物 manifest の設定スキーマに従うか（未宣言のキー・型違い・modes が能力外は不可）。 */
export function executionSettingsProblems(exec: Execution, manifest: Pick<PluginManifestV1, "settings" | "capabilities">): string[] {
  const p: string[] = [];
  const fields = new Map(manifest.settings.fields.map((f) => [f.key, f]));
  for (const [k, v] of Object.entries(exec.settings)) {
    const f = fields.get(k);
    if (!f) p.push(`settings.${k}: not declared in the manifest settings schema`);
    else {
      const pr = settingValueProblem(f, v);
      if (pr) p.push(`settings.${k}: ${pr}`);
    }
  }
  for (const m of exec.modes) if (!manifest.capabilities[m === "worker" ? "worker" : "interactive"]) p.push(`modes: ${m} is not a capability of the plugin`);
  return p;
}
