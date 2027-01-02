export declare const DEFAULT_LISTEN_HOST: string;
export declare const MIN_CENTER_TOKEN_LEN: number;
export interface CheckedWebConfig {
  readonly center: { readonly url: string; readonly token: string };
  readonly listen: { readonly host: string; readonly port: number };
  readonly guardEnv: Readonly<Record<string, string | undefined>>;
  readonly mcpAppSandbox?: { readonly url: string; readonly parentOrigin: string; readonly port?: number };
}
export declare function checkMcpAppSandbox(json: unknown, listenPort: number | undefined, err: (message: string) => void): CheckedWebConfig["mcpAppSandbox"];
export declare function checkWebConfig(json: unknown): { errors: string[]; config?: CheckedWebConfig };
