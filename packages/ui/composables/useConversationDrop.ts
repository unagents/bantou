// UI9: 会話の session の外枠で file の drop を受け、入力欄（Composer）の添付に足す（pty には打たない）。
// desktop は window の drag-drop（path、物理 pixel の位置）を外枠の上で離れた時だけ、web は外枠の DOM の drop（File）。
import { onBeforeUnmount, onMounted, type Ref } from "vue";
import { attachesFileObjects, onFilesDropped } from "../api/attachment";

export interface ConversationDropTarget {
  attachPaths: (paths: string[]) => Promise<void>;
  attachFiles: (files: File[]) => Promise<void>;
}

export function useConversationDrop(frame: Ref<HTMLElement | null>, composer: Ref<ConversationDropTarget | null>, locked: () => boolean) {
  function onWindowDrop(paths: string[], pos: { x: number; y: number }) {
    const r = frame.value?.getBoundingClientRect();
    if (!r || !composer.value || paths.length === 0 || locked()) return;
    const x = pos.x / window.devicePixelRatio;
    const y = pos.y / window.devicePixelRatio;
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) return;
    void composer.value.attachPaths(paths);
  }
  function onDragOver(ev: DragEvent) {
    if (attachesFileObjects() && ev.dataTransfer?.types.includes("Files")) ev.preventDefault();
  }
  function onDrop(ev: DragEvent) {
    if (!attachesFileObjects()) return;
    const files = Array.from(ev.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    ev.preventDefault();
    if (!composer.value || locked()) return;
    void composer.value.attachFiles(files);
  }
  let unlisten: (() => void) | null = null;
  let gone = false;
  onMounted(() => {
    onFilesDropped(onWindowDrop).then(
      (u) => (gone ? u() : (unlisten = u)),
      () => {}, // plain browser: no window drag-drop events
    );
  });
  onBeforeUnmount(() => {
    gone = true;
    unlisten?.();
  });
  return { onDragOver, onDrop };
}
