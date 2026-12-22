# agent-plugin/claude（試作・#119）

現行の Claude CLI 実行部（`packages/agent-bridge/src/plugins/claude` の `startInteractive`）を再利用する、Claude のエージェントプラグイン 1 本。試作のみで、現行の稼働経路（Center / Server / UI / CLI 実行）は変更しない。

根拠の設計: `packages/agent-bridge/docs/bantou-agent-class-design.md`、`packages/agent-bridge/docs/agent-message-formats.md`（commit `9ca63516`）。

## 構成

- `manifest.json`: エージェント名、入口 file（`entry`）、モデル名（`models`）、既定（`defaultModel`）。
- `src/claude.ts`: 入口。モデル名の生成関数を named export する（今は `sonnet` だけ。default export は無い）。
- `dist/claude.mjs`: ビルドした入口（commit しない）。
- `test/plugin.test.mjs`: 合成試験（偽 CLI）。
- `scripts/real-run.mjs`: 実環境の確認（実物の claude CLI）。

## 使い方

```js
const model = (await import(agentFileURL))[modelName](); // 例: modelName = "sonnet"
const q = model.query({ prompt, options }); // options は Claude Agent SDK の Options に合わせた名前
for await (const m of q) { /* 共通 message。各 message に sessionId。入力ごとに kind: "result"（type: success | error | interrupted） */ }
await q.interrupt(); // 今の turn を止める（現行の中断処理へつなぐ）
```

- `prompt` は文字列か、継続入力の AsyncIterable。全部の入力に result を返すと stream が終わる。
- 承認は `options.canUseTool` で処理する（無ければ deny）。

## 手順

前提: repo の root で `bun install --frozen-lockfile` 済み（`packages/agent-bridge/node_modules` を使う）。以下は `packages/agent-plugin/claude` で実行する。

```sh
node scripts/build.mjs   # dist/claude.mjs を作る（bun build）
npm run typecheck        # 型検査
npm test                 # ビルド + 合成試験（偽 CLI。実物の claude は使わない）
npm run real             # ビルド + 実環境の確認（認可済みの claude CLI が要る。実際に 1 回実行する）
```

- 合成試験は、ビルド済みの入口を file URL の動的 import で読み、最初の入力・追加入力・result・resume・承認・失敗・中断・sessionId を確認する。
- 実環境の確認は、専用の一時 workdir・新規 session で固定の短い文字列を返させる入力を 1 回だけ送り、受け取った message を JSON の行で出す。道具は拒否し、終了時に workdir を消す。設定・鍵・稼働中の session は触らない。

## 未対応（この試作の範囲外）

- image の入力、`systemPrompt` の置き換え（append だけ対応）。
- Sonnet 以外のモデル、他エージェント。
