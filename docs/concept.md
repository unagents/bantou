# bantou の概念（ユーザー確定、2026-10-29）

設計判断の前提。ここに反する決め事を作らない。実装手段は「今はこう」であり、概念ではない。

## 登場者

```
ユーザー ── 番頭（bantou） ── center ── master-cap ┄┄ remote-cap ── worker
          1 対 1（仮）              （PM、複数）     （server 上）
```

- 番頭: どこにも属さず、ユーザーの面倒だけを見る。ユーザーは番頭と話し、番頭が全部を切り盛りする。PM（master-cap）を用意するのも番頭。
- center: backend の server（画面には GraphQL、エージェントには MCP を出す）。master-cap が住む場所（生存圏）で、master-cap の起動と管理を持つ。desktop が裏で起こす形と、desktop と別に常駐する形（bantou-center）がある（「今は」の実装。`docs/design/center-graphql-server.md` の決定 1・3）。
- master-cap: プロジェクトの PM。ドメイン知識を注入され、考えて指示を出す。製造はしない。考える点を除けば、ただの中継役。
- remote-cap: 本質的には master-cap と一体の、仕組みの上の存在。server が作って起動する。
- worker: remote-cap が起動する作業者。

## 原則

1. master-cap に要るのは「考えて指示を出す」ことだけ。実体（素の Claude session であること、起動場所、path）は本質ではない。
2. center は master-cap に必要な道具を持たせてよい（起動時に付ける、center のコマンドにする等）。master-cap を素の session のまま置く理由は薄い。
3. ユーザーから master-cap までは対話の session があればよい。desktop にとって center や server がどこにあるかは関心事ではない。
4. path や server が問題になるのは、remote-cap が worker や session を起動する時から。
5. どの server で作業するか、worker を何本使うかを、ユーザーからはできるだけ見えなくしてプロジェクトを回す。これが bantou スタイル。master-cap に見えること自体は問題ない。
6. 資源を無駄にしない。session ごとに重い仕組みを抱えさせない。共有できるものは center が持つ。
7. 設計の前提として Claude Code の hooks（settings・plugin で付ける SessionStart・Stop・UserPromptSubmit など）を利用しない。例外はありうるが原則（利用者の決定、2026-12-08。原文「まず、設計の前提としてhooksは利用しない。例外はありうるが原則。これは、基本方針として設計反映必須」）。hooks を使う設計は、その事と理由を設計書に書き、利用者の判断を得る。今ある使用の一覧は `docs/design/hooks-inventory.md`（現状の調べ。廃止の順と時期は未決）。

## プロジェクト（ユーザー確定、2026-12-28）

1. プロジェクトは番頭が持つ。master-cap はプロジェクトに付けられる PM で、PM が替わってもプロジェクトは残る。
2. プロジェクトの正体は目的（達成したいゴール）。リポジトリを軸に動かす。
3. プロジェクトは基本は続く物。終わりは在り得るが、基本ではない。
4. プロジェクトが持つ物は「目的」と「リポジトリの定義」。今の範囲としての決めで、後で足せる。
5. リポジトリは 1 プロジェクトに 1 つ。対応先はローカル git・Gitea・GitHub。
6. 指定が無ければローカル git を自動で作る。プロジェクトは常にリポジトリを 1 つ持つ。
7. リポジトリは後から替えられる。替えても同じプロジェクトのまま。

聞き取りの記録と、配置・権限・移行の決めは `docs/design/project-repository.md`。

## 「今は」の実装（いずれ変わり得る）

- master-cap の起動手段: `claude remote-control`。最善でも確定でもない。
- 通信基盤: agent-messenger（protocol `bantou`）。インフラとしては長く使うかもしれない。
- 目指す形: agent-messenger の通信部分（client、broker との接続）は center が持つ。master-cap には protocol と、それを使う MCP tool の function だけを持たせる。master-cap ごとに agent-messenger の MCP を抱えさせない。
- master-cap から server への指示は protocol `bantou` で送る。送る道具は center が master-cap に持たせる。
- worker の実プロセスは server が remote-cap の依頼（server の `/mcp` の tool）で起動する。起動すると決めるのは remote-cap（登場者の定義は変わらない）。
- 生存は `claude -p --output-format stream-json` の出力が続いているかで見る。server が remote-cap と worker の出力を要約し、protocol `bantou` の `activity` 通知で center に送る。center が保持して desktop に見せる。

## 判断の手順

- 新しい決め事を作る前に、それが概念（上の原則）か、「今は」の実装かを分けて書く。
- 実装都合を概念に格上げしない。概念に反する実装は、「今は」として理由と移行先を書く。
