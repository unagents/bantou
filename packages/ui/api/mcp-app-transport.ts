// The Host's end of the messages with the Sandbox iframe (#290): the transport of ext-apps, which checks the source window, and on the
// web also the exact origin in both directions. No `~` import, so a test can drive it with a made-up window.
import { PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";

/**
 * `origin`: the exact origin of the Sandbox. A message of the iframe from any other origin (the frame went elsewhere) is dropped
 * before the transport sees it, and a message of the Host is delivered to that origin only. null = the source window alone is checked
 * (the desktop, whose sandbox is a custom scheme).
 *
 * `onPressed`: the Sandbox page says that the `tools/call` of this id, which follows, came with a press of the user inside the View, and
 * which one. The page drops every `ui/notifications/sandbox-` message of the View, so the View cannot say it itself.
 */
export function mcpAppFrameTransport(win: Window, origin: string | null, onPressed?: (requestId: unknown, press: unknown) => void): PostMessageTransport {
  if (origin === null) return new PostMessageTransport(win, win);
  const drop = (ev: MessageEvent) => {
    if (ev.source !== win) return;
    if (ev.origin !== origin) return ev.stopImmediatePropagation();
    if (ev.data?.method !== "ui/notifications/sandbox-user-activation") return;
    ev.stopImmediatePropagation(); // for this Host alone, not a message of the protocol
    onPressed?.(ev.data.params?.id, ev.data.params?.press);
  };
  class ExactOriginTransport extends PostMessageTransport {
    override async start(): Promise<void> {
      window.addEventListener("message", drop, true);
      await super.start();
    }
    override async close(): Promise<void> {
      window.removeEventListener("message", drop, true);
      await super.close();
    }
  }
  const target = { postMessage: (message: unknown) => win.postMessage(message, origin) } as unknown as Window;
  return new ExactOriginTransport(target, win);
}
