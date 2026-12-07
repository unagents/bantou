// The confirmation screen of "center を更新". Talks to the app through four commands:
// update_load, update_start, update_progress, update_close (src-tauri/src/update_window.rs).
(function () {
  "use strict";
  const invoke = window.__TAURI__.core.invoke;
  const $ = (id) => document.getElementById(id);
  // What update_load gave last (null: nothing to confirm).
  let view = null;
  let starting = false;

  function show(id, text) {
    const el = $(id);
    el.textContent = text || "";
    el.hidden = !text;
  }

  // The update can be pressed once the user saw what it stops, and said that it may.
  function refreshStart() {
    $("start").disabled = starting || !view || (view.needsStopOk && !$("stop-ok").checked);
    $("stop-ok").disabled = starting;
  }

  function fill(v) {
    $("host").textContent = v.host;
    $("from").textContent = v.from;
    $("to").textContent = v.to;
    $("working").replaceChildren(
      ...v.working.map((s) => {
        const li = document.createElement("li");
        li.textContent = s.name + "（" + s.state + "）";
        return li;
      }),
    );
    $("working-box").hidden = v.working.length === 0;
    $("no-working").hidden = v.needsStopOk;
    show("working-error", v.workingError ? "作業中の session を確かめられない: " + v.workingError : "");
    $("stop-ok").checked = false;
    $("stop-ok-row").hidden = !v.needsStopOk;
  }

  async function load() {
    view = null;
    refreshStart();
    $("confirm").hidden = true;
    show("loading", "center に聞いている…");
    try {
      const v = await invoke("update_load");
      if (v.to) {
        fill(v);
        view = v;
        $("confirm").hidden = false;
      } else {
        show("message", "更新する版が無いか、更新の途中。menu bar の「center を更新」で確かめる。");
      }
    } catch (e) {
      show("error", String(e));
    }
    show("loading", "");
    refreshStart();
  }

  // Follows the update until it ends. One that goes well ends this app, and the screen with it.
  async function follow() {
    $("confirm").hidden = true;
    $("close").textContent = "閉じる";
    for (;;) {
      const p = await invoke("update_progress");
      show("message", p.busy ? "更新している: " + p.text + "。center が止まると、この画面は閉じる。結果は menu bar の「center を更新」に出る。" : "");
      if (!p.busy) {
        show("message", "更新の結果: " + p.text);
        return;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  $("stop-ok").addEventListener("change", refreshStart);

  $("start").addEventListener("click", async () => {
    if (starting || !view) return;
    starting = true;
    refreshStart();
    show("error", "");
    let failure = null;
    try {
      await invoke("update_start", { version: view.to, stopOk: view.needsStopOk && $("stop-ok").checked });
    } catch (e) {
      failure = e || {};
    }
    starting = false;
    if (failure) {
      // Sessions began to work since the screen was drawn: drawn again, to be confirmed again.
      if (failure.again) await load();
      show("error", failure.message || String(failure));
      refreshStart();
      return;
    }
    try {
      await follow();
    } catch (e) {
      show("error", String(e));
    }
  });

  $("close").addEventListener("click", () => invoke("update_close"));

  load();
})();
