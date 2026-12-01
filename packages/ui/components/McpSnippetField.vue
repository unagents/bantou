<script setup lang="ts">
import { centerConnectSnippets, centerMcpSnippets } from "../api";
import type { CenterConnectSnippets } from "../types";

// The connection snippet for a session that uses the center as an MCP tool (design 8.1 #11): it carries a key of the `mcp` kind,
// which cannot resolve an approval. The key is asked from the center (`POST /auth/key`) only when the user presses the button, and
// kept for this token while the app runs (in memory; an app restart makes a new one): keys are not revoked, so a key is not made again for a changed IP or a reopened dialog.
const props = defineProps<{ bind: string; port: number; token: string; /** why the key cannot be asked now (the center in use is not answering, a draft is invalid); null: it can */ unavailable: string | null }>();
const toast = useToast();

// token -> the key made for it (kept while the app runs)
const keys = useState<Record<string, string>>("mcp-snippet-keys", () => ({}));
const snippets = ref<CenterConnectSnippets | null>(null);
const tab = ref<"mcpJson" | "claudeCode">("mcpJson");
const TABS = [
  { label: "mcp.json", value: "mcpJson" },
  { label: "claude mcp add", value: "claudeCode" },
];
const busy = ref(false);
const error = ref<string | null>(null);
let seq = 0;

// With a key already made, the snippets follow the IP / port at once (no new key).
watch(
  () => [props.bind, props.port, props.token, keys.value[props.token]] as const,
  async ([bind, port, token, key]) => {
    const mine = ++seq;
    if (!key) {
      snippets.value = null;
      return;
    }
    try {
      const r = await centerConnectSnippets(bind, port, key);
      if (mine === seq) snippets.value = r;
    } catch (e) {
      if (mine === seq) error.value = String(e);
    }
  },
  { immediate: true },
);

async function make() {
  busy.value = true;
  error.value = null;
  try {
    const r = await centerMcpSnippets(props.bind, props.port, props.token);
    if (!r.key) throw new Error("鍵が返らなかった");
    keys.value = { ...keys.value, [props.token]: r.key };
  } catch (e) {
    error.value = String(e);
  } finally {
    busy.value = false;
  }
}

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.add({ title: "MCP 用の接続設定 をコピーした", color: "success" });
  } catch (e) {
    error.value = `コピーに失敗: ${String(e)}`;
  }
}
</script>

<template>
  <UFormField
    label="MCP 用の接続設定"
    description="center を MCP の道具として使う session（Claude Code など）に貼る。承認の確定はできない鍵。作った鍵は失効できない。app を起動し直すと作り直しになる"
  >
    <div class="flex flex-col gap-2" data-testid="center-mcp-snippet-field">
      <div v-if="!snippets">
        <UButton
          size="sm"
          variant="outline"
          color="neutral"
          icon="i-lucide-key-round"
          label="MCP 用の接続設定を作る"
          :loading="busy"
          :disabled="!!unavailable"
          data-testid="center-mcp-snippet-make"
          @click="make"
        />
        <p v-if="unavailable" class="text-cork-muted mt-1 text-xs" data-testid="center-mcp-snippet-unavailable">{{ unavailable }}</p>
      </div>
      <template v-else>
        <UTabs v-model="tab" :items="TABS" size="sm" :content="false" class="w-full" data-testid="center-mcp-snippet-tabs" />
        <div class="relative">
          <pre class="bg-cork-elevated max-h-48 overflow-auto p-2 pr-10 text-xs" data-testid="center-mcp-snippet">{{ snippets[tab] }}</pre>
          <UButton
            class="absolute top-1 right-1"
            size="xs"
            variant="ghost"
            color="neutral"
            icon="i-lucide-copy"
            aria-label="MCP 用の接続設定をコピー"
            data-testid="center-mcp-snippet-copy"
            @click="copy(snippets[tab])"
          />
        </div>
      </template>
      <p v-if="error" class="text-cork-danger-text text-xs whitespace-pre-wrap" data-testid="center-mcp-snippet-error">{{ error }}</p>
    </div>
  </UFormField>
</template>
