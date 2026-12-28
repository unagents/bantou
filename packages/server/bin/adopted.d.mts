export const ADOPTED_FILE: string;
export const DEFAULT_SPEC_TEMPLATE: string;
export interface AdoptedRecord {
  spec: string;
  version: string;
  at?: string;
}
export type FetchResult = { ok: true; version: string } | { ok: false; error: string };
export function adoptedPath(configPath: string): string;
export function fixedSpec(template: string, version: string): string;
export function specTemplate(configPath: string): string;
export function readAdopted(configPath: string): AdoptedRecord | undefined;
export function writeAdopted(configPath: string, rec: { spec: string; version: string }): void;
export function fetchVersion(spec: string, env?: Record<string, string | undefined>): FetchResult;
export function resolveSuperviseCommand(opts: {
  configPath: string;
  selfVersion: string;
  fetch?: (spec: string, env?: Record<string, string | undefined>) => FetchResult;
  env?: Record<string, string | undefined>;
}): { spec: string; version: string; cmd: string; args: string[] } | undefined;
