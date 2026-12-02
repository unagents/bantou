export interface BrokerConfig {
  port: number;
  bind: string;
  discovery: "on" | "off";
  token: string;
}
export const DEFAULT_BROKER: Readonly<BrokerConfig>;
export const BROKER_HANDLE: unique symbol;
export function parseBrokerConfig(v: unknown, path: string): BrokerConfig;
export function readBrokerConfig(configPath: string): BrokerConfig;
export interface StartBrokerLike {
  (opts: { port: number; bind: string; token: string; discovery: boolean; stateFile: string }): Promise<{ port: number; id: string; close(): Promise<void> }>;
}
export function loadBrokerModule(serverDir: string): Promise<{ startBroker: StartBrokerLike }>;
/** 立てた内蔵 broker。 */
export interface OwnBroker {
  port: number;
  id: string;
  close(): Promise<void>;
}
export function startOwnBroker(opts: { startBroker: StartBrokerLike; broker: BrokerConfig; workspace: string; log: (m: string) => void }): Promise<OwnBroker>;
