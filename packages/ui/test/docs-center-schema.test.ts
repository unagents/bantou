// @ts-nocheck  center の SDL を直接読む test（desktop の型の検査の対象に入るため）
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildASTSchema, parse, validate } from "../../center/node_modules/graphql/index.mjs";
import { typeDefs } from "../../center/src/graphql/schema-types";
import { queryTypeDefs } from "../../center/src/graphql/schema-query";
import { mutationTypeDefs } from "../../center/src/graphql/schema-mutation";
import { subscriptionTypeDefs } from "../../center/src/graphql/schema-subscription";
import { requestTypeDefs } from "../../center/src/graphql/schema-request";
import { conversationTypeDefs } from "../../center/src/graphql/schema-conversation";
import {
  mCreateSession, mCreateSessionWithAgentId, mWakeSession, M_SET_SESSION_MODEL, M_SET_SESSION_MODEL_INTERRUPT,
  qSessions, S_SESSIONS_CHANGED,
} from "../api/graphql-docs";
import { ALL_SESSION_FIELDS } from "../api/session-fields-util";

// 画面の document を、Center の本物の schema で検証する（mock だけで通った物を「動く」としない）
test("モデルの表示・model 付きの作成・設定・削除による変更の知らせの document は center の schema を通る", () => {
  // center の本物の SDL（packages/center の schema-*.ts）。resolver は要らない
  const schema = buildASTSchema(parse([typeDefs, queryTypeDefs, mutationTypeDefs, subscriptionTypeDefs, requestTypeDefs, conversationTypeDefs].join("\n")));
  const f = ALL_SESSION_FIELDS;
  const docs = [
    qSessions(f), mCreateSessionWithAgentId(f, true), mCreateSessionWithAgentId(f, false), mCreateSession(f, true),
    mWakeSession(f), M_SET_SESSION_MODEL, M_SET_SESSION_MODEL_INTERRUPT, S_SESSIONS_CHANGED,
  ];
  for (const d of docs) assert.deepEqual(validate(schema, parse(d)).map((e) => e.message), []);
});
