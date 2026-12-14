<script setup lang="ts">
// The detail of one request of the changes list, over the list as a modal (full screen on a phone). The center reads OpenSpec
// MCP and answers; this only draws it: what each part shows is decided by the pure functions of api/request-detail-util.ts.
// The detail is read when it opens and when "読み込み直す" is pressed, never by itself.
import {
  areaNotes,
  artifactArea,
  currentStep,
  describeBodyUnreadable,
  describeHistoryNoSource,
  describeMissingSource,
  describeRequestFailure,
  formatDateTime,
  isBodyUnreadable,
  itemKey,
  itemLabel,
  laneShown,
  managedView,
  newestFirst,
  statusList,
  stepStatusText,
  STEPS_NO_SOURCE_TEXT,
  titleState,
  UNSUPPORTED_OPERATIONS_TEXT,
} from "../api/request-detail-util";
import type { DeleteTarget } from "../api/request-delete-util";

const props = defineProps<{ session: string; requestId: string; fullscreen?: boolean }>();
const emit = defineEmits<{
  /** The detail was closed (nothing changed in the center). */
  close: [];
  /** The request was deleted, or is gone: the list is to be read again now (the parent closes the detail). */
  removed: [];
  /** The request may be gone or half gone: the list is to be read again now (the detail stays open). */
  settled: [];
}>();

const open = ref(true);
watch(open, (value) => {
  if (!value) emit("close");
});

const { state, reload } = useRequestDetail(() => props.session, () => props.requestId);
const detail = computed(() => state.value.detail);
const failure = computed(() => (state.value.error ? describeRequestFailure(state.value.error) : null));

const title = computed(() => (detail.value && titleState(detail.value.title) === "titled" ? detail.value.title! : "依頼の詳細"));
const laneName = computed(() => (detail.value ? laneShown(detail.value) : null));
const managed = computed(() => (detail.value ? managedView(detail.value) : null));
const bodyUnreadable = computed(() => (detail.value ? isBodyUnreadable(detail.value) : false));
const bodyUnreadableText = computed(() => describeBodyUnreadable(detail.value?.missingSources));
const missing = computed(() => (detail.value?.missingSources ?? []).map(describeMissingSource));
const steps = computed(() => [...(detail.value?.steps ?? [])].sort((a, b) => a.position - b.position));
const current = computed(() => currentStep(detail.value?.steps ?? []));
const history = computed(() => newestFirst(detail.value?.history ?? []));
const area = computed(() => (detail.value ? artifactArea(detail.value) : null));
const documents = computed(() => area.value?.documents ?? []);
const notes = computed(() => (area.value ? areaNotes(area.value) : []));
const statusItems = computed(() => (detail.value ? statusList(detail.value) : []));

// One preview for every frame and card; the dialog holds the one document that is open (none: closed).
const openDocument = ref<{ name: string; capability?: string } | null>(null);
const previewOpen = computed({
  get: () => openDocument.value !== null,
  set: (v: boolean) => {
    if (!v) openDocument.value = null;
  },
});
const openPreview = (item: { name: string; capability?: string }) => { openDocument.value = { name: item.name, capability: item.capability }; };
// When the open document is no longer there (after a reload), close the preview so it does not open by itself when it comes back.
watch(documents, (list) => {
  const o = openDocument.value;
  if (o && !list.some((d) => itemKey(d) === itemKey(o))) openDocument.value = null;
});

// Deletion: the button shows only when the center says the request can be deleted.
const deleting = ref<DeleteTarget | null>(null);
function askDelete() {
  const d = detail.value;
  if (d) deleting.value = { id: props.requestId, title: d.title ?? "", change: d.change, lane: d.lane ?? "" };
}
function deletedOrGone() {
  deleting.value = null;
  emit("removed");
}
function settled() {
  void reload();
  emit("settled");
}
</script>

<template>
  <UModal
    v-model:open="open"
    :title="title"
    description="依頼の中身、レーン、protocol の手順、成果物、履歴"
    :fullscreen="fullscreen"
    :ui="{ content: fullscreen ? '' : 'max-w-3xl', header: 'shrink-0 pe-12 sm:pe-14', footer: 'shrink-0' }"
  >
    <template #body>
      <div class="flex flex-col gap-3" data-testid="request-detail">
        <p v-if="state.loading && !detail" class="text-cork-muted text-sm" data-testid="request-detail-loading">読み込んでいます…</p>
        <div v-if="failure" class="border-cork-danger-border bg-cork-danger-bg wrap-anywhere rounded-lg border p-3 text-sm" data-testid="request-detail-error">
          <p class="text-cork-danger-text font-medium">{{ failure.title }}</p>
          <p v-if="failure.detail" class="text-cork-muted mt-1 text-xs">{{ failure.detail }}</p>
        </div>

        <template v-if="detail">
          <section class="border-cork-border rounded-lg border p-3" data-testid="request-fields">
            <div v-if="laneName" class="mb-3 flex flex-wrap items-center gap-2"><RequestLaneBadge :lane="laneName" /></div>
            <p v-else class="text-cork-warning-text mb-3 text-sm" data-testid="lane-unreadable">この依頼の状態（レーン）を読めませんでした。</p>
            <p v-if="titleState(detail.title) === 'unreadable'" class="text-cork-warning-text mb-3 text-sm" data-testid="title-unreadable">タイトルを読めませんでした。</p>
            <p v-else-if="titleState(detail.title) === 'untitled'" class="text-cork-muted mb-3 text-sm" data-testid="title-untitled">（無題）</p>
            <dl v-if="managed" class="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-x-4 gap-y-3 text-sm">
              <div><dt class="text-cork-muted text-xs">プロジェクト</dt><dd :class="managed.project.kind === 'unreadable' ? 'text-cork-warning-text' : ''" data-testid="managed-project">{{ managed.project.text }}</dd></div>
              <div><dt class="text-cork-muted text-xs">種別</dt><dd :class="managed.kindItem.kind === 'unreadable' ? 'text-cork-warning-text' : ''" data-testid="managed-kind">{{ managed.kindItem.text }}</dd></div>
              <div><dt class="text-cork-muted text-xs">protocol</dt><dd :class="managed.protocol.kind === 'unreadable' ? 'text-cork-warning-text' : ''" data-testid="managed-protocol">{{ managed.protocol.text }}</dd></div>
              <div>
                <dt class="text-cork-muted text-xs">タグ</dt>
                <dd v-if="managed.tagsUnreadable" class="text-cork-warning-text" data-testid="managed-tags">読めません</dd>
                <dd v-else class="flex flex-wrap gap-1" data-testid="managed-tags">
                  <span v-for="t in managed.tags" :key="t.text" class="border-cork-border rounded border px-1.5 py-px text-xs">{{ t.text }}</span>
                  <span v-if="!managed.tags.length">—</span>
                </dd>
              </div>
              <div><dt class="text-cork-muted text-xs">更新</dt><dd data-testid="managed-updated">{{ formatDateTime(detail.updatedAt) }}</dd></div>
            </dl>
            <div class="border-cork-border mt-3 border-t pt-3" data-testid="request-body">
              <p v-if="bodyUnreadable" class="text-cork-warning-text wrap-anywhere text-sm" data-testid="body-unreadable">{{ bodyUnreadableText }}</p>
              <MarkdownView v-else-if="detail.body" :source="detail.body" />
              <p v-else class="text-cork-muted text-sm">（本文なし）</p>
            </div>
          </section>

          <div v-if="missing.length" class="border-cork-warning-text/50 rounded-lg border p-3" data-testid="missing-sources">
            <p class="text-cork-warning-text text-sm font-medium">読み出せていない情報があります</p>
            <p class="text-cork-muted mt-1 text-xs">空なのではなく、取得できていません。</p>
            <ul class="mt-1 space-y-1 text-xs">
              <li v-for="(m, i) in missing" :key="i" class="wrap-anywhere" data-testid="missing-source"><b>{{ m.name }}</b>: <template v-if="m.reason">{{ m.reason }}</template><span v-if="m.detail" class="ml-1 font-mono opacity-80">{{ m.detail }}</span></li>
            </ul>
          </div>

          <section class="border-cork-border rounded-lg border p-3" data-testid="steps">
            <h3 class="mb-2 text-sm font-semibold">protocol の手順</h3>
            <p v-if="current" class="text-cork-muted mb-2 text-xs" data-testid="current-step">今の手順: <b>{{ current.key }}</b></p>
            <ol v-if="steps.length" class="space-y-1 text-sm">
              <li v-for="s in steps" :key="s.key" class="flex items-center gap-2" :data-status="s.status" data-testid="step">
                <span class="size-2 rounded-full" :class="s.status === 'done' ? 'bg-cork-success-text' : s.status === 'active' ? 'bg-cork-accent' : 'bg-cork-border'" />
                <span>{{ s.key }}</span>
                <span class="text-cork-muted text-xs">{{ stepStatusText(s.status) }}</span>
              </li>
            </ol>
            <p v-else class="text-cork-muted text-sm" data-testid="steps-empty">{{ STEPS_NO_SOURCE_TEXT }}</p>
          </section>

          <section v-if="statusItems.length" class="border-cork-border rounded-lg border p-3" data-testid="artifact-statuses">
            <h3 class="mb-2 text-sm font-semibold">成果物の状態の一覧</h3>
            <ul class="space-y-1 text-sm">
              <li v-for="item in statusItems" :key="itemKey(item)" class="flex flex-wrap items-center gap-2" data-testid="artifact-status">
                <span class="font-mono">{{ item.name }}</span>
                <span v-if="item.capability" class="text-cork-muted font-mono text-xs">{{ item.capability }}</span>
                <span class="border-cork-border text-cork-muted rounded border px-1.5 py-px text-xs" data-testid="artifact-status-word">{{ item.status }}</span>
              </li>
            </ul>
          </section>

          <section v-if="documents.length" class="border-cork-border rounded-lg border p-3" data-testid="artifact-steps">
            <h3 class="mb-2 text-sm font-semibold">openspec の成果物</h3>
            <div class="space-y-2">
              <RequestArtifactStep v-for="d in documents" :key="itemKey(d)" :name="d.name" :capability="d.capability" :approval="d.approval" @open="openPreview(d)" />
            </div>
          </section>

          <section class="border-cork-border rounded-lg border p-3" data-testid="history">
            <h3 class="mb-2 text-sm font-semibold">履歴（新しい順）</h3>
            <ul v-if="history.length" class="divide-cork-border divide-y text-sm">
              <li v-for="(h, i) in history" :key="i" class="flex items-start gap-3 py-2" data-testid="history-entry">
                <span class="text-cork-muted w-36 shrink-0 font-mono text-xs">{{ formatDateTime(h.atMs) }}</span>
                <span class="min-w-0 flex-1">{{ h.summary }}</span>
              </li>
            </ul>
            <p v-else class="text-cork-muted wrap-anywhere text-sm" data-testid="history-empty">{{ describeHistoryNoSource(detail.missingSources) }}</p>
          </section>

          <p class="border-cork-border bg-cork-surface text-cork-muted rounded-lg border p-3 text-sm" data-testid="unsupported">{{ UNSUPPORTED_OPERATIONS_TEXT }}</p>

          <section class="border-cork-border rounded-lg border p-3" data-testid="artifacts">
            <h3 class="mb-2 text-sm font-semibold">成果物</h3>
            <div v-if="documents.length" class="flex gap-3 overflow-x-auto">
              <RequestArtifactCard v-for="d in documents" :key="itemKey(d)" :name="d.name" :capability="d.capability" :approval="d.approval" @open="openPreview(d)" />
            </div>
            <p
              v-for="note in notes"
              :key="note.key"
              class="wrap-anywhere mt-2 text-sm"
              :class="note.warn ? 'text-cork-warning-text' : 'text-cork-muted'"
              :data-testid="note.warn ? 'artifacts-missing' : 'artifacts-empty'"
            >{{ note.text }}</p>
          </section>
        </template>
      </div>

      <RequestArtifactPreview v-if="openDocument" v-model:open="previewOpen" :session="session" :request-id="requestId" :name="openDocument.name" :capability="openDocument.capability" />
      <RequestDeleteDialog v-if="deleting" :key="deleting.id" :session="session" :target="deleting" @close="deleting = null" @gone="deletedOrGone" @deleted="deletedOrGone" @settled="settled" />
    </template>
    <template #footer>
      <div class="flex w-full flex-wrap justify-end gap-2">
        <UButton v-if="detail?.deletable" color="error" variant="outline" size="sm" icon="i-lucide-trash-2" data-testid="delete-request" @click="askDelete">削除</UButton>
        <UButton color="neutral" variant="outline" size="sm" :loading="state.loading" data-testid="reload" @click="reload">読み込み直す</UButton>
        <UButton color="neutral" variant="outline" size="sm" data-testid="request-detail-close" @click="open = false">閉じる</UButton>
      </div>
    </template>
  </UModal>
</template>
