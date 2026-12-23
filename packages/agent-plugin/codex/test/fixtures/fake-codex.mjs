#!/usr/bin/env node
// 偽の codex。`--version` は版を返し（BANTOU_FAKE_CODEX_VERSION で替えられる）、それ以外は agent-bridge の偽 app-server（対話用）として動く。
// 振る舞いの目印（turn の text: SLOW・ASK・ASKQ・ASKHANG・MODEL・CRASH・DIE）と env（FAKE_LOG・FAKE_STATE・FAKE_STARTED）は偽 app-server の先頭の説明を参照。
if (process.argv.includes("--version")) {
  process.stdout.write(`codex-cli ${process.env.BANTOU_FAKE_CODEX_VERSION ?? "0.174.0"}\n`);
  process.exit(0);
}
await import("../../../../agent-bridge/test/plugins/codex/fixtures/fake-interactive-app-server.mjs");
