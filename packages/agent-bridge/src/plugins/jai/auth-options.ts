/**
 * 会話を始める時の認証の指定。SDK 0.2.0 から、会話は常に project `jai` の Project の鍵で話す（鍵の読み取りは SDK の中だけ）。
 * project は `jai` か無指定だけが通り、他は SDK が理由付きで断る。なので、jai-tui の config.json の `project` を補う事はやめた（0.1.x の時の動き）。
 * 渡された指定はそのまま返す: 明示の project・resume には介入せず、個人の認証・別の profile・別の鍵へ切り替える事もしない。
 */
export function jaiAuthOptions<T extends object>(options: T & { project?: string; resume?: string }, _env: NodeJS.ProcessEnv = process.env): T & { project?: string; resume?: string } {
  return options;
}
