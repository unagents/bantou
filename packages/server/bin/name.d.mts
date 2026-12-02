export const NAME_KEY_SALT: string;
export const NAME_KEY_LENGTH: number;
export const NAME_PREFIX_PATTERN: RegExp;
export function readMachineId(platform?: NodeJS.Platform): string;
export function assertNamePrefix(v: unknown, where: string): string;
export function nameKey(machineId: string): string;
export function buildServerName(machineId: string, prefix?: string): string;
export function resolveServerName(opts: { machineId?: () => string; optionPrefix?: string; configPrefix?: string }): string;
