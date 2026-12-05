// The settings screen of bantou-center. Talks to the app through three commands:
// settings_load, settings_save, center_restart (src-tauri/src/settings_window.rs).
(function () {
  "use strict";
  const invoke = window.__TAURI__.core.invoke;
  const FIELDS = ["workspace", "claude", "port", "keyRanges", "publicHost", "token"];
  const TEXT_FIELDS = ["workspace", "claude", "port", "keyRanges", "publicHost"];
  const $ = (id) => document.getElementById(id);
  // What each text field held right after the last load: a field still holding it is not sent, so the save leaves
  // that item of the file as it is (also a value the screen cannot show, e.g. a port written as a string).
  let shown = {};

  function show(id, text) {
    const el = $(id);
    el.textContent = text || "";
    el.hidden = !text;
  }

  function clearResults() {
    for (const f of FIELDS) show("error-" + f, "");
    show("message", "");
    show("save-error", "");
  }

  function setBusy(busy) {
    for (const el of document.querySelectorAll("input, textarea, button")) el.disabled = busy;
  }

  function fill(values) {
    for (const f of TEXT_FIELDS) $(f).value = values[f] || "";
    // Read back from the fields: what the user sees (an <input> drops line breaks, for one).
    shown = {};
    for (const f of TEXT_FIELDS) shown[f] = $(f).value;
    $("token").value = "";
    $("token-remove").checked = false;
    $("token-state").textContent = values.tokenSet ? "設定済み" : "未設定";
    $("token-remove-row").hidden = !values.tokenSet;
  }

  async function load() {
    try {
      fill(await invoke("settings_load"));
      show("load-error", "");
      $("form").hidden = false;
    } catch (e) {
      // A file that cannot be read as the config is not edited from here.
      $("form").hidden = true;
      show("load-error", String(e) + "（~/.local/share/bantou/center-server.json を直接直す）");
    }
  }

  // Only the fields the user changed (an emptied field is sent as "": the item is removed).
  function input() {
    const out = {};
    for (const f of TEXT_FIELDS) {
      if ($(f).value !== shown[f]) out[f] = $(f).value;
    }
    const token = $("token").value;
    if ($("token-remove").checked) {
      out.tokenAction = "remove";
    } else if (token !== "") {
      out.tokenAction = "set";
      out.token = token;
    } else {
      out.tokenAction = "keep";
    }
    return out;
  }

  // Returns true when saved. Errors are put on the screen.
  async function save() {
    clearResults();
    if ($("token-remove").checked && $("token").value !== "") {
      show("error-token", "新しい値を入れるか、消すかの、どちらかにする");
      return false;
    }
    try {
      await invoke("settings_save", { input: input() });
    } catch (e) {
      if (e && e.fields) {
        for (const f of FIELDS) show("error-" + f, e.fields[f]);
        show("save-error", "保存していない。入力を直す。");
      } else {
        show("save-error", "保存できない: " + (e && e.message ? e.message : String(e)));
      }
      return false;
    }
    await load();
    return true;
  }

  $("save").addEventListener("click", async () => {
    setBusy(true);
    const saved = await save();
    setBusy(false);
    if (saved) show("message", "保存した。反映には center の起動し直しが要る。");
  });

  function askRestart(asking) {
    $("confirm").hidden = !asking;
    $("buttons").hidden = asking;
  }

  $("save-restart").addEventListener("click", () => {
    clearResults();
    askRestart(true);
  });

  $("confirm-cancel").addEventListener("click", () => askRestart(false));

  $("confirm-ok").addEventListener("click", async () => {
    askRestart(false);
    setBusy(true);
    if (await save()) {
      show("message", "保存した。center を起動し直している…");
      try {
        await invoke("center_restart");
        show("message", "保存して、center を起動し直した。");
      } catch (e) {
        show("message", "保存した。");
        show("save-error", "center を起動し直せない: " + String(e));
      }
    }
    setBusy(false);
  });

  load();
})();
