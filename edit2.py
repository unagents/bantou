import re
s=open("daemon.ts").read()
s=s.replace("  launchPluginProblem,\n","  parseLaunch,\n  checkAgentSelection,\n").replace("  type PluginInfo,\n","  type WorkerCapabilities,\n")
s=s.replace('''  /** server-info の plugins（キャッシュから。答える度に probe しない）。省略時は載せない。 */
  plugins?: () => PluginInfo[];''','''  /** server-info の workerCapabilities（キャッシュから。答える度に probe しない）。省略時は載せず、選択つきの launch は断る。 */
  capabilities?: () => WorkerCapabilities;''')
# remove brokenPluginLaunch
i=s.index("/** launch の形（plugin の指定を除く）"); j=s.index("export interface Dispatcher")
s=s[:i]+s[j:]
# replace the !msg block
i=s.index("    const msg = parseServerMessage(m.text);"); j=s.index("    d.log(`指示受信")
s=s[:i]+'''    // agentSelection が不正な launch は、待ちに入れる前に、親へ理由つきの失敗を 1 回だけ返す（worker は起こさない）
    const cl = parseLaunch(m.text);
    if (cl.kind === "invalid-selection") {
      d.log(`launch を断る（agentSelection が不正）: from=${from} reason=${cl.reason}`);
      await rejectLaunch(cl.parentId, cl.reason, `agentSelection が不正（${cl.reason}）`);
      return;
    }
    const msg = parseServerMessage(m.text);
    if (!msg) {
      d.log(`無視: from=${from} text=${ignoreText(m.text)}`);
      return;
    }
'''+s[j:]
s=s.replace('''  const handle: Dispatcher["handle"] = async (m) => {''','''  const rejectLaunch = async (parentId: string, reason: string, detail: string): Promise<void> => {
    // parent-id が cap の名前として読める時だけ送る。読めなければ log だけ
    if (!isValidCapName(parentId) || d.sendToCap === undefined) { d.log(`断りの送り先（parent-id）が読めない: reason=${reason}`); return; }
    await d.sendToCap(parentId, { status: "failed", content: `worker を起こさなかった: ${detail}` }).catch((e: unknown) => d.log(`断りの report を送れない: ${e instanceof Error ? e.message : String(e)}`));
  };
  const handle: Dispatcher["handle"] = async (m) => {''',1)
s=s.replace('''          // 2.5.0: plugin の指定は protocol の guard を通った形。許可・使えるか・model は worker を起こす前に job が確かめる
          ...(msg.pluginId !== undefined ? { pluginId: msg.pluginId } : {}),
          ...(msg.modelId !== undefined ? { modelId: msg.modelId } : {}),
''','''          ...(sel !== undefined ? { agentSelection: { version: 1 as const, pluginId: sel.pluginId, modelId: sel.modelId, agentOptions: {} } } : {}),
''')
s=s.replace('''        const workerId = newWorkerId();
''','''        // 2.5.0: agentSelection は自分の今の能力で確かめ、知らない plugin / model は待ちに入れる前に断る（別のモデルには替えない）。能力に載せた後で使えなくなった物は起動の時点で断る
        const sel = msg.agentSelection;
        if (sel !== undefined) {
          const chk = d.capabilities === undefined ? ({ ok: false, reason: "unsupported-server" } as const) : checkAgentSelection(d.capabilities(), sel);
          if (!chk.ok) {
            const reason = chk.reason === "unsupported-server" ? "unavailable-plugin" : chk.reason;
            d.log(`launch を断る（agentSelection が今の能力に無い）: from=${from} reason=${reason} plugin=${sel.pluginId}`);
            await rejectLaunch(msg["parent-id"], reason, `agentSelection を受けられない（${reason}）: plugin=${sel.pluginId} model=${sel.modelId}`);
            return;
          }
        }
        const workerId = newWorkerId();
''',1)
s=s.replace("...(d.plugins !== undefined ? { plugins: d.plugins() } : {}),","...(d.capabilities !== undefined ? { workerCapabilities: d.capabilities() } : {}),")
s=s.replace("plugins: () => agents.plugins(),","capabilities: () => agents.workerCapabilities(),")
open("daemon.ts","w").write(s)

w=open("worker.ts").read()
w=w.replace('''  /** 2.5.0: この worker を動かす plugin。無ければ今までの Claude の経路。 */
  pluginId?: string;
  /** 2.5.0: catalog の model id（launch の時。reply の起こし直しでは state の物）。 */
  modelId?: string;''','''  /** 2.5.0: この worker の agent と model（launch の agentSelection。reply の起こし直しでは記録の物）。無ければ今までの Claude の経路（model / workerArgs）。 */
  agentSelection?: AgentSelection;''')
w=w.replace('''      const plug = input.pluginId;
      if (plug !== undefined) {
        const chk = deps.agents.check(plug, kind === "launch" ? input.modelId : undefined, { requireModel: kind === "launch" && plug !== "claude" });''','''      const selection = input.agentSelection;
      const plug = selection?.pluginId;
      if (plug !== undefined && selection !== undefined) {
        const chk = deps.agents.check(plug, selection.modelId, { requireModel: true });''')
w=w.replace("await send({ status: \"failed\", content: `worker を起こさなかった: ${chk.message}` });","await send({ status: \"failed\", content: `worker を起こさなかった（unavailable-plugin）: ${chk.message}` });")
w=w.replace('''        ...(plug !== undefined ? { plugin_id: plug } : {}),
        ...(input.modelId !== undefined ? { model_id: input.modelId } : {}),''','''        ...(selection !== undefined ? { agent_selection: selection } : {}),''')
w=w.replace('''    ...(st.plugin_id !== undefined ? { pluginId: st.plugin_id } : {}),
    ...(st.model_id !== undefined ? { modelId: st.model_id } : {}),''','''    ...(st.agent_selection !== undefined ? { agentSelection: st.agent_selection } : {}),''')
open("worker.ts","w").write(w)

t=open("state.ts").read()
t=t.replace('''  /** この worker を動かす plugin（2.5.0）。無ければ Claude（旧い記録・旧い launch）。旧い版の server は無視して読める。 */
  plugin_id?: string;
  /** launch の catalog の model id（plugin の launch）。 */
  model_id?: string;''','''  /** launch の agentSelection（2.5.0。版・pluginId・modelId・空の option）。無ければ旧い形（Claude の model / worker_args）。旧い記録は読み替えない。旧い版の server は無視して読める。 */
  agent_selection?: AgentSelection;''')
t=t.replace('st.plugin_id !== undefined && st.plugin_id !== "claude"','st.agent_selection !== undefined && st.agent_selection.pluginId !== "claude"')
t=t.replace('''    (o.plugin_id !== undefined && !isString(o.plugin_id)) ||
    (o.model_id !== undefined && !isString(o.model_id)) ||''','''    (o.agent_selection !== undefined && !isAgentSelection(o.agent_selection)) ||''')
t=t.replace('''    ...(o.plugin_id !== undefined ? { plugin_id: o.plugin_id } : {}),
    ...(o.model_id !== undefined ? { model_id: o.model_id } : {}),''','''    ...(o.agent_selection !== undefined ? { agent_selection: o.agent_selection } : {}),''')
open("state.ts","w").write(t)

p=open("pending.ts").read()
p=p.replace('''    (i.pluginId !== undefined && !isStr(i.pluginId)) ||
    (i.modelId !== undefined && !isStr(i.modelId)) ||''','''    (i.agentSelection !== undefined && !isAgentSelection(i.agentSelection)) ||''')
p=p.replace("j.input.pluginId !== undefined","j.input.agentSelection !== undefined")
open("pending.ts","w").write(p)
