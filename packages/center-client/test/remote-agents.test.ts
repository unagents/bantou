import assert from "node:assert/strict";
import { test } from "node:test";
import { REMOTE_AGENT_SERVERS_QUERY, REMOVE_REMOTE_AGENT_MUTATION, SESSION_REMOTE_AGENTS_QUERY, SET_REMOTE_AGENT_MUTATION } from "../src/index.ts";

test("remote agents: the documents name the fields of the Center's schema", () => {
  assert.match(REMOTE_AGENT_SERVERS_QUERY, /remoteAgentServers[\s\S]*models \{ modelId label \}/);
  assert.match(REMOTE_AGENT_SERVERS_QUERY, /servers \{ name connected state version message agents \{/);
  assert.match(SESSION_REMOTE_AGENTS_QUERY, /session\(name: \$name\) \{ name remoteAgents \{ server pluginId modelId state message \}/);
  assert.match(SET_REMOTE_AGENT_MUTATION, /setRemoteAgent\(session: \$session, server: \$server, pluginId: \$pluginId, modelId: \$modelId\)/);
  assert.match(REMOVE_REMOTE_AGENT_MUTATION, /removeRemoteAgent\(session: \$session, server: \$server\)/);
});
