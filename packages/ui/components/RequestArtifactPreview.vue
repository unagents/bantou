<script setup lang="ts">
// The preview of one document over the detail (named by its name and capability). Each time it opens it reads the content
// again; what it shows is decided by previewView only, and the content is not kept once it closes.
import { getSessionRequestArtifact } from "../api";
import { describeRequestFailure, itemLabel, previewView } from "../api/request-detail-util";
import { toRequestDetailError } from "../api/session-changes-util";

const props = defineProps<{ session: string; requestId: string; name: string; capability?: string }>();
const open = defineModel<boolean>("open", { required: true });

const pending = ref(false);
const data = ref<{ content: string } | null>(null);
const failure = ref<unknown>(null);
let ticket = 0;

async function fetchContent() {
  const mine = ++ticket;
  pending.value = true;
  data.value = null;
  failure.value = null;
  try {
    const got = await getSessionRequestArtifact(props.session, props.requestId, props.name, props.capability);
    if (mine === ticket) data.value = got;
  } catch (e) {
    if (mine === ticket) failure.value = e;
  } finally {
    if (mine === ticket) pending.value = false;
  }
}

watch(
  open,
  (isOpen) => {
    if (isOpen) void fetchContent();
    else {
      ticket++;
      pending.value = false;
      data.value = null;
      failure.value = null;
    }
  },
  { immediate: true },
);

const view = computed(() => previewView({ pending: pending.value, data: data.value, error: failure.value }));
const failed = computed(() => (view.value.kind === "failed" ? describeRequestFailure(toRequestDetailError(view.value.error)) : null));
</script>

<template>
  <UModal v-model:open="open" :title="itemLabel(props)" description="成果物の中身（開くたびに読み込む）" :ui="{ content: 'max-w-3xl' }">
    <template #body>
      <div data-testid="artifact-preview">
        <p v-if="view.kind === 'loading'" class="text-cork-muted text-sm" data-testid="artifact-preview-loading">中身を読み込んでいます…</p>
        <MarkdownView v-else-if="view.kind === 'content'" :source="view.text" />
        <div v-else-if="failed" class="text-cork-danger-text wrap-anywhere text-sm" data-testid="artifact-preview-failed">
          <p>{{ failed.title }}</p>
          <p v-if="failed.detail" class="mt-1 text-xs">{{ failed.detail }}</p>
        </div>
      </div>
    </template>
  </UModal>
</template>
