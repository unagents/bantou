<script setup lang="ts">
// Connecting a Gitea (docs/design/project-repository.md 4.1): URL, ID, password and, for a TOTP account, the 6-digit code.
// The password and the code live only in this component while the call runs: they are put in no store, no setting and no log, and
// both are emptied when the call ends (connected or not).
import { giteaConnect } from "../api/repo";
import { otpError, type GiteaConnectResult } from "../api/repo-util";

const props = defineProps<{ /** Connecting again: the URL of the connection (it can be changed). */ baseUrl?: string }>();
const emit = defineEmits<{ done: [result: GiteaConnectResult]; cancel: [] }>();

const baseUrl = ref(props.baseUrl ?? "");
const username = ref("");
const password = ref("");
const otp = ref("");
const busy = ref(false);
const error = ref<string | null>(null);
const otpProblem = computed(() => otpError(otp.value));
const ready = computed(() => !!baseUrl.value.trim() && !!username.value.trim() && !!password.value && !otpProblem.value);

async function submit() {
  if (busy.value || !ready.value) return;
  busy.value = true;
  error.value = null;
  try {
    emit("done", await giteaConnect({ baseUrl: baseUrl.value, username: username.value, password: password.value, otp: otp.value }));
  } catch (e) {
    error.value = e instanceof Error ? e.message : "接続できなかった";
  } finally {
    password.value = "";
    otp.value = "";
    busy.value = false;
  }
}
onBeforeUnmount(() => {
  password.value = "";
  otp.value = "";
});
</script>

<template>
  <form class="flex min-w-0 flex-col gap-3" data-testid="repo-gitea-form" @submit.prevent="submit">
    <p class="text-cork-muted text-xs">center が、入れた ID・パスワードで bantou 用の access token を Gitea に作る。パスワードとコードは保存しない</p>
    <UFormField label="URL">
      <UInput v-model="baseUrl" class="w-full font-mono" placeholder="https://gitea.example.com" autocapitalize="off" autocorrect="off" spellcheck="false" :disabled="busy" data-testid="repo-gitea-url" />
    </UFormField>
    <UFormField label="ID">
      <UInput v-model="username" class="w-full" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" :disabled="busy" data-testid="repo-gitea-username" />
    </UFormField>
    <UFormField label="パスワード">
      <UInput v-model="password" type="password" class="w-full" autocomplete="off" :disabled="busy" data-testid="repo-gitea-password" />
    </UFormField>
    <UFormField label="6 桁のコード（任意）" help="2 要素認証（TOTP）を使っている account だけ入れる" :error="otpProblem ?? undefined">
      <UInput v-model="otp" class="w-full font-mono" inputmode="numeric" maxlength="6" autocomplete="off" :disabled="busy" data-testid="repo-gitea-otp" />
    </UFormField>
    <p v-if="error" class="text-cork-danger-text text-xs break-words whitespace-pre-wrap" data-testid="repo-gitea-error">{{ error }}</p>
    <div class="flex flex-wrap justify-end gap-2">
      <UButton variant="ghost" color="neutral" label="やめる" :disabled="busy" data-testid="repo-gitea-cancel" @click="emit('cancel')" />
      <UButton type="submit" label="接続する" :loading="busy" :disabled="!ready || busy" data-testid="repo-gitea-submit" />
    </div>
  </form>
</template>
