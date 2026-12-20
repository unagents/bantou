import re
for f,pfx,sha,extra in [("prev-version-compat","","3e58eeed",0),("pending-prev-compat","","3e58eeed",0),("state-prev-compat","","04ea9074",0)]:
    s=open(f+".test.ts").read()
    s=re.sub(r'  let oldDir: string;\n  try \{[^\n]*\n','  const oldDir = join(pkgDir, "test/fixtures/prev-%s"); // 前の公開版の写し（git の無い写しでも動く）\n'%sha,s)
    s=re.sub(r'    for \(const f of \["state", "paths"\]\) \{\n.*?\n    \}\n','',s,flags=re.S) if f=="prev-version-compat" else s
    s=re.sub(r'    for \(const f of \[[^\n]*execFileSync[^\n]*\n','',s)
    s=s.replace('    await rm(oldDir, { recursive: true, force: true });\n','')
    s=s.replace("plugin_id: \"claude\", model_id: \"opus\"","agent_selection: sel(\"claude\", \"opus\")").replace("plugin_id: \"codex\", model_id: \"m1\"","agent_selection: sel(\"codex\", \"m1\")")
    s=re.sub(r'pluginId: "(\w+)", modelId: "(\w+)"',r'agentSelection: sel("\1", "\2")',s)
    s=s.replace("\ntest(","\nconst sel = (pluginId: string, modelId: string) => ({ version: 1 as const, pluginId, modelId, agentOptions: {} });\n\ntest(",1)
    open(f+".test.ts","w").write(s)
