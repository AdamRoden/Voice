/**
 * VoiceOsk — on-screen keyboard + prediction chips.
 * Orthography lives in composeInsert (app); this module never calls applyInsert.
 *
 * Public API:
 *   VoiceOsk.bindCompose({ ... onCommand?, onEnter? })
 *   VoiceOsk.setVisible(bool) / isVisible() / schedulePredict() / refresh()
 *
 * Command key (⌘): host onCommand(key) — same table as hardware Cmd/Ctrl (AacHotkeys).
 * Enter: host onEnter() when provided (speak); otherwise inserts newline.
 *
 * Chip refresh ownership: schedulePredict only when
 *   (a) host setText runs while OSK is visible, or
 *   (b) caret moves without a text mutation (click/select/keyup), or
 *   (c) host undo/redo that does not go through setText.
 * Prediction-row Home, Left, Right, and End call host setCaret and do not record undo.
 * Keystrokes do not schedule here — they go through setText via composeInsert.
 *
 * Layout: 3 chrome rows shared by alpha / sym; faces plug mid-key strings.
 * Design budget ~12u per row (W.* + letter faces). Per-row --row-units from JS.
 * Dual-home (intentional): `!` on shift+. and on symbols digit-shift / r2.
 */
(function (global) {
  "use strict";

  /* ---- key descriptors: { ch, u? } | { action, label|icon, u? } ---- */
  /** Shared chrome widths (letter unit = 1). Rows target sum ≈ 12. */
  const W = {
    tab: 0.9,
    bksp: 1.2,
    shift: 1.3,
    cmd: 0.9,
    sym: 0.9,
    space: 1.5,
    punct: 0.9, // , '
    period: 0.9,
    enter: 1.2
  };

  /**
   * Alpha letter widths (lowercased lookup). Default 1.0 when omitted.
   * 0.9: q w y d f j z x v b
   * 1.0: u i o p s g k c m
   * 1.1: e r t a h l n
   */
  const LETTER_U = {
    q: 0.9, w: 0.9, y: 0.9, d: 0.9, f: 0.9, j: 0.9, z: 0.9, x: 0.9, v: 0.9, b: 0.9,
    u: 1.0, i: 1.0, o: 1.0, p: 1.0, s: 1.0, g: 1.0, k: 1.0, c: 1.0, m: 1.0,
    e: 1.1, r: 1.1, t: 1.1, a: 1.1, h: 1.1, l: 1.1, n: 1.1
  };

  /** @param {number} [u] width in letter units (default 1) */
  function ch(c, u) {
    const k = { ch: c };
    if (u != null && u !== 1) k.u = u;
    return k;
  }
  function act(action, label, u) {
    const k = { action: action, label: label };
    if (u != null && u !== 1) k.u = u;
    return k;
  }
  function actIcon(action, icon, u) {
    const k = { action: action, icon: icon };
    if (u != null && u !== 1) k.u = u;
    return k;
  }
  function chars(s) {
    return String(s).split("").map((c) => ch(c));
  }
  /** Alpha letters with per-glyph unit widths from LETTER_U. */
  function letterKeys(s) {
    return String(s).split("").map((c) => {
      const u = LETTER_U[c.toLowerCase()];
      return u != null ? ch(c, u) : ch(c);
    });
  }
  function face(keys) {
    return { keys: keys || [] };
  }
  function keyU(k) {
    return typeof k.u === "number" ? k.u : 1;
  }

  /**
   * Shared 3-row frame. faces: { mid1, mid2, left3, right3, symLabel }.
   * Punct shift maps (both layers): ,→?  '→"  .→!
   */
  function chromeRows(shift, faces) {
    return [
      face([
        actIcon("tab", "keyboard_tab", W.tab),
        ...faces.mid1,
        actIcon("backspace", "backspace", W.bksp)
      ]),
      face([
        actIcon("shift", "shift", W.shift),
        ...faces.mid2,
        ch(shift ? "?" : ",", W.punct),
        ch(shift ? "\"" : "'", W.punct)
      ]),
      face([
        actIcon("ctrl", "keyboard_command_key", W.cmd),
        act("symbols", faces.symLabel, W.sym),
        ...faces.left3,
        actIcon("space", "space_bar", W.space),
        ...faces.right3,
        ch(shift ? "!" : ".", W.period),
        actIcon("enter", "keyboard_return", W.enter)
      ])
    ];
  }

  function layoutAlpha(shift) {
    const letter = (s) => letterKeys(shift ? s.toUpperCase() : s);
    return chromeRows(shift, {
      mid1: letter("qwertyuiop"),
      mid2: letter("asdfghjkl"),
      left3: letter("zxcv"),
      right3: letter("bnm"),
      symLabel: "123?"
    });
  }

  function layoutSym(shift) {
    /*
     * Digits → US top-row punct. r2: ( ) → < > ; & * → ± §.
     * r3: [ ] → { }. Shared punct slots from chromeRows.
     */
    return chromeRows(shift, {
      mid1: chars(shift ? "!@#$%^&*()" : "1234567890"),
      mid2: chars(shift ? "`~^|\\±§<>" : "!@#$%&*()"),
      left3: chars(shift ? "·°{}" : "_=[]"),
      right3: chars(shift ? "—¿¡" : "-+/"),
      symLabel: "ABC"
    });
  }

  function currentLayout() {
    if (isSymbol) return layoutSym(isShift);
    return layoutAlpha(isShift);
  }

  /**
   * Phones only (narrow widths). iPad and landscape use the system keyboard
   * unless Settings turns the custom keyboard on.
   * Keep in sync with css/app.css @media (max-width: 600px) OSK hide.
   */
  const PHONE_OSK_MQ = "(max-width: 600px)";
  const LS_OSK = "aac_osk_visible";
  const LS_OSK_V3 = "aac_osk_default_v3";

  function oskAllowed() {
    try {
      return !(window.matchMedia && window.matchMedia(PHONE_OSK_MQ).matches);
    } catch (_) {
      return true;
    }
  }

  /** Single source for pred chip gap; applied as --osk-pred-gap on the row. */
  const PRED_GAP_PX = 6;

  /**
   * Caret cluster after the word chips. Ligatures match Gazer's compose
   * prediction icons: alignLeft, arrowWest, arrowEast, alignRight.
   */
  const PRED_NAV = [
    { dir: "home", icon: "align_horizontal_left", label: "Start of message" },
    { dir: "left", icon: "west", label: "Move left" },
    { dir: "right", icon: "east", label: "Move right" },
    { dir: "end", icon: "align_horizontal_right", label: "End of message" }
  ];

  let opts = null;
  let root = null;
  let predRow = null;
  let predChips = null;
  let predNav = null;
  let keysEl = null;
  let visible = false;
  /** User preference only — never overwritten by phone policy. */
  let userPrefersOsk = false;
  let isShift = false;
  let isCtrl = false;
  let isSymbol = false;
  let predTimer = 0;
  let lastSnap = { chips: [], prefix: "", ctxWords: [] };
  let predResizeObserver = null;
  let keysResizeObserver = null;

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function keyClass(k) {
    const parts = [];
    if (k.action) {
      parts.push("action");
      if (k.action === "shift" && isShift) parts.push("latched");
      if (k.action === "ctrl" && isCtrl) parts.push("latched");
    } else {
      parts.push("char");
    }
    return parts.join(" ");
  }

  /** Face row: --row-units / --gaps / --u for CSS unit grid. */
  function appendFaceRow(parent, rowSpec) {
    const keys = (rowSpec && rowSpec.keys) || [];
    const row = el("div", "osk-row");
    const units = keys.map(keyU);
    const totalU = units.reduce((a, b) => a + b, 0) || 1;
    const gaps = Math.max(0, keys.length - 1);
    row.style.setProperty("--row-units", String(totalU));
    row.style.setProperty("--gaps", String(gaps));
    keys.forEach((k, i) => {
      const btn = renderKey(k);
      btn.style.setProperty("--u", String(units[i]));
      row.appendChild(btn);
    });
    parent.appendChild(row);
  }

  const ACTION_ARIA = {
    shift: "Shift",
    ctrl: "Command",
    space: "Space",
    backspace: "Backspace",
    enter: "Speak",
    symbols: "Symbols",
    tab: "Tab"
  };

  function renderKey(k) {
    if (k.action) return keyBtn(k.label, keyClass(k), k.action, null, k.icon);
    return keyBtn(k.ch, keyClass(k), null, k.ch);
  }

  function renderKeys() {
    if (!keysEl) return;
    keysEl.innerHTML = "";
    currentLayout().forEach((rowSpec) => appendFaceRow(keysEl, rowSpec));
    syncKeyRowHeight();
  }

  /**
   * Publish keyboard row height as --osk-row-h so the prediction strip can
   * size to 70% of a letter-key row (CSS: calc(var(--osk-row-h) * 0.7)).
   */
  function syncKeyRowHeight() {
    if (!root || !keysEl) return;
    const sample =
      keysEl.querySelector(".osk-key.char") || keysEl.querySelector(".osk-key");
    if (!sample) return;
    const h = sample.getBoundingClientRect().height;
    if (h > 0) root.style.setProperty("--osk-row-h", h.toFixed(2) + "px");
  }

  function ensureKeysResizeObserver() {
    if (!keysEl || keysResizeObserver || typeof ResizeObserver === "undefined") return;
    keysResizeObserver = new ResizeObserver(() => {
      syncKeyRowHeight();
    });
    keysResizeObserver.observe(keysEl);
  }

  function keyBtn(label, cls, action, char, icon) {
    const b = el("button", "osk-key " + (cls || ""));
    b.type = "button";
    if (icon) {
      const span = el("span", "material-symbols-outlined", icon);
      span.setAttribute("aria-hidden", "true");
      b.appendChild(span);
      if (action && ACTION_ARIA[action]) b.setAttribute("aria-label", ACTION_ARIA[action]);
    } else if (label != null) {
      b.textContent = label;
    }
    if (action) b.dataset.action = action;
    else b.dataset.char = char != null ? char : label;
    b.addEventListener("click", onKeyClick);
    b.addEventListener("pointerdown", (e) => e.preventDefault());
    return b;
  }

  function consumeModifiers() {
    let dirty = false;
    if (isShift) {
      isShift = false;
      dirty = true;
    }
    if (isCtrl) {
      isCtrl = false;
      dirty = true;
    }
    if (dirty) renderKeys();
  }

  /** Action key handlers — keep onKeyClick a thin dispatcher. */
  const ACTION_HANDLERS = {
    backspace() {
      if (isCtrl && typeof opts.onCommand === "function") {
        opts.onCommand("backspace");
        consumeModifiers();
        return;
      }
      doBackspace(false);
      consumeModifiers();
    },
    shift() {
      isShift = !isShift;
      renderKeys();
    },
    ctrl() {
      isCtrl = !isCtrl;
      renderKeys();
    },
    symbols() {
      isSymbol = !isSymbol;
      isShift = false;
      renderKeys();
    },
    space() {
      insert(" ");
      consumeModifiers();
    },
    tab() {
      insert("\t");
      consumeModifiers();
    },
    enter() {
      if (typeof opts.onEnter === "function") {
        opts.onEnter();
        consumeModifiers();
        return;
      }
      insert("\n");
      consumeModifiers();
    }
  };

  function onKeyClick(e) {
    const btn = e.currentTarget;
    const action = btn.dataset.action;
    if (action && ACTION_HANDLERS[action]) {
      ACTION_HANDLERS[action]();
      return;
    }
    const chVal = btn.dataset.char;
    if (chVal == null) return;
    if (isCtrl) {
      handleCtrlChord(chVal);
      consumeModifiers();
      return;
    }
    insert(chVal);
    consumeModifiers();
  }

  /** Command-key chords (⌘ then letter) → host onCommand (AacHotkeys). */
  function handleCtrlChord(chVal) {
    if (typeof opts.onCommand !== "function") return;
    const lower = String(chVal).toLowerCase();
    const handled = opts.onCommand(lower);
    // Host setText already schedules chips; only force refresh when undo/redo ran.
    if (handled !== false && (lower === "z" || lower === "y")) schedulePredict();
  }

  /** Host owns orthography via insertText (composeInsert → setText → schedule). */
  function insert(str) {
    if (!opts) return;
    if (typeof opts.insertText === "function") {
      opts.insertText(str);
    } else if (typeof opts.setText === "function" && typeof opts.getText === "function") {
      const text = opts.getText();
      const caret = opts.getCaret ? opts.getCaret() : { start: text.length, end: text.length };
      const start = caret.start != null ? caret.start : text.length;
      const end = caret.end != null ? caret.end : start;
      opts.setText(text.slice(0, start) + str + text.slice(end), start + String(str).length);
    }
    if (opts.onChange) opts.onChange();
  }

  function wordLeft(text, pos) {
    let i = Math.max(0, Math.min(pos, text.length));
    while (i > 0 && /\s/.test(text[i - 1])) i--;
    while (i > 0 && !/\s/.test(text[i - 1])) i--;
    return i;
  }

  function doBackspace(ctrl) {
    if (!opts || typeof opts.getText !== "function" || typeof opts.setText !== "function") return;
    const text = opts.getText();
    const caret = opts.getCaret ? opts.getCaret() : { start: text.length, end: text.length };
    let start = caret.start;
    let end = caret.end;
    if (start !== end) {
      opts.setText(text.slice(0, start) + text.slice(end), start);
    } else if (start > 0) {
      const delStart = ctrl ? wordLeft(text, start) : start - 1;
      opts.setText(text.slice(0, delStart) + text.slice(start), delStart);
    }
    if (opts.onChange) opts.onChange();
  }

  function chipLabel(chip) {
    if (chip == null) return "";
    if (typeof chip === "string") return chip;
    return chip.text != null ? String(chip.text) : "";
  }

  function chipAction(chip) {
    if (chip && typeof chip === "object" && chip.action) return chip.action;
    return "append";
  }

  function applyPrediction(chip) {
    if (!opts || !chip) return;
    const label = chipLabel(chip);
    if (!label) return;
    const action = chipAction(chip);
    const text = opts.getText ? opts.getText() : "";
    const caret = opts.getCaret ? opts.getCaret() : { start: text.length, end: text.length };
    const upTo = text.slice(0, caret.start);
    const end = caret.end;
    const replacePrev = action === "replacePrev";

    let start = caret.start;
    let piece = label + " ";

    if (replacePrev) {
      // Fail closed: only rewrite when a completed prior word is at the caret.
      const m = upTo.match(/([a-zA-Z']+)(\s*)$/i);
      if (!m) return;
      start = caret.start - m[0].length;
      const trail = m[2] && m[2].length ? m[2] : " ";
      piece = label + trail;
    } else {
      const match = upTo.match(/([A-Za-z'’‘]+)$/);
      if (match) start = caret.start - match[1].length;
      else if (upTo.length && !/\s$/.test(upTo)) piece = " " + label + " ";
    }

    if (typeof opts.setText === "function") {
      opts.setText(text.slice(0, start) + piece + text.slice(end), start + piece.length);
    }
    if (global.VoicePredict && typeof VoicePredict.recordAccept === "function") {
      const ctx = replacePrev
        ? (lastSnap.ctxWords || []).slice(0, -1)
        : lastSnap.ctxWords || [];
      VoicePredict.recordAccept(ctx, label);
    }
    if (opts.onChange) opts.onChange();
  }

  function makePredChip(chip) {
    const label = chipLabel(chip);
    const b = el("button", "osk-pred-chip", label);
    b.type = "button";
    if (chipAction(chip) === "replacePrev") {
      b.classList.add("osk-pred-chip--correct");
      b.title = "Did you mean " + label + "?";
    }
    b.addEventListener("pointerdown", (e) => e.preventDefault());
    b.addEventListener("click", () => applyPrediction(chip));
    return b;
  }

  /**
   * Caret-only. Home and End jump. Left and Right step one character, or
   * collapse a selection to its near or far edge. Does not record undo.
   */
  function moveCaret(dir) {
    if (!opts || typeof opts.setCaret !== "function") return;
    const text = opts.getText ? String(opts.getText()) : "";
    const len = text.length;
    const caret = opts.getCaret ? opts.getCaret() : { start: len, end: len };
    let start = Number.isFinite(caret.start) ? caret.start : len;
    let end = Number.isFinite(caret.end) ? caret.end : start;
    start = Math.max(0, Math.min(start, len));
    end = Math.max(0, Math.min(end, len));
    const lo = Math.min(start, end);
    const hi = Math.max(start, end);
    let pos = hi;
    if (dir === "home") pos = 0;
    else if (dir === "end") pos = len;
    else if (dir === "left") pos = start !== end ? lo : Math.max(0, lo - 1);
    else if (dir === "right") pos = start !== end ? hi : Math.min(len, hi + 1);
    opts.setCaret(pos);
  }

  function makePredNavButton(spec) {
    const b = el("button", "osk-pred-nav-btn");
    b.type = "button";
    b.setAttribute("aria-label", spec.label);
    b.title = spec.label;
    const icon = el("span", "material-symbols-outlined", spec.icon);
    icon.setAttribute("aria-hidden", "true");
    b.appendChild(icon);
    b.addEventListener("pointerdown", (e) => e.preventDefault());
    b.addEventListener("click", () => moveCaret(spec.dir));
    return b;
  }

  /**
   * Render only as many prediction chips as fit in the chips well.
   * The caret cluster stays outside that well, so it is never pruned.
   * Batch-append then prune the tail (one construction pass).
   * Width 0 → leave empty; ResizeObserver re-runs after layout.
   */
  function renderPredictions(chips) {
    if (!predChips) return;
    predChips.innerHTML = "";
    const list = chips && chips.length ? chips : [];
    if (!list.length) {
      predChips.appendChild(el("span", "osk-pred-empty", "Predictions appear as you type"));
      return;
    }

    const available = predChips.clientWidth;
    if (available <= 0) return;

    const frag = document.createDocumentFragment();
    const buttons = [];
    for (let i = 0; i < list.length; i++) {
      const b = makePredChip(list[i]); // {text, action} or string
      frag.appendChild(b);
      buttons.push(b);
    }
    predChips.appendChild(frag);

    let used = 0;
    for (let i = 0; i < buttons.length; i++) {
      const w = buttons[i].offsetWidth;
      const need = i === 0 ? w : used + PRED_GAP_PX + w;
      if (need > available && i > 0) {
        for (let j = i; j < buttons.length; j++) predChips.removeChild(buttons[j]);
        break;
      }
      // Single chip wider than the well: keep it (overflow:hidden) rather than empty.
      used = need;
    }
  }

  function recapPredictions() {
    if (!visible) return;
    renderPredictions(lastSnap.chips || []);
  }

  function ensurePredResizeObserver() {
    if (!predChips || predResizeObserver || typeof ResizeObserver === "undefined") return;
    predResizeObserver = new ResizeObserver(() => {
      if (visible) recapPredictions();
    });
    predResizeObserver.observe(predChips);
  }

  function schedulePredict() {
    if (!visible) return;
    clearTimeout(predTimer);
    predTimer = setTimeout(refresh, 60);
  }

  function refresh() {
    if (!opts || !visible) return;
    const text = opts.getText ? opts.getText() : "";
    const caret = opts.getCaret ? opts.getCaret() : { start: text.length, end: text.length };
    const pos = caret.end != null ? caret.end : caret.start;
    let chips = [];
    let prefix = "";
    let ctxWords = [];
    if (global.VoicePredict && typeof VoicePredict.suggest === "function") {
      try {
        if (!VoicePredict.ready) VoicePredict.init();
        const res = VoicePredict.suggest(text, pos);
        chips = res.chips || [];
        prefix = res.activePrefix || "";
        ctxWords = res.ctxWords || [];
      } catch (e) {
        console.warn("[VoiceOsk] predict failed", e);
      }
    }
    if (!chips.length && !String(text).trim()) {
      chips = ["I", "I'm", "You", "What", "How", "Can", "Yes", "No", "Thanks"].map(
        (t) => ({ text: t, action: "append" })
      );
    }
    lastSnap = { chips, prefix, ctxWords };
    renderPredictions(chips);
  }

  function buildShell() {
    if (predResizeObserver) {
      predResizeObserver.disconnect();
      predResizeObserver = null;
    }
    if (keysResizeObserver) {
      keysResizeObserver.disconnect();
      keysResizeObserver = null;
    }
    root.innerHTML = "";
    root.classList.add("osk-panel");
    const top = el("div", "osk-top-strip");
    predRow = el("div", "osk-pred-row");
    predRow.style.setProperty("--osk-pred-gap", PRED_GAP_PX + "px");
    predChips = el("div", "osk-pred-chips");
    predChips.setAttribute("role", "list");
    predChips.setAttribute("aria-label", "Word predictions");
    predNav = el("div", "osk-pred-nav");
    predNav.setAttribute("role", "group");
    predNav.setAttribute("aria-label", "Move the caret");
    for (let i = 0; i < PRED_NAV.length; i++) {
      predNav.appendChild(makePredNavButton(PRED_NAV[i]));
    }
    predRow.appendChild(predChips);
    predRow.appendChild(predNav);
    top.appendChild(predRow);
    keysEl = el("div", "osk-keys");
    root.appendChild(top);
    root.appendChild(keysEl);
    renderKeys();
    renderPredictions([]);
    ensurePredResizeObserver();
    ensureKeysResizeObserver();
  }

  /** Internal mount — not on public API; use bindCompose. */
  function mountInternal(options) {
    opts = options || {};
    root = opts.root;
    if (!root) throw new Error("VoiceOsk requires root panel element");
    buildShell();
    if (global.VoicePredict && typeof VoicePredict.init === "function") {
      try {
        VoicePredict.init();
        const warm =
          typeof VoicePredict.loadModels === "function"
            ? VoicePredict.loadModels()
            : typeof VoicePredict.loadFrequencyList === "function"
              ? VoicePredict.loadFrequencyList()
              : null;
        if (warm && typeof warm.then === "function") {
          warm.then(() => {
            if (visible) refresh();
          }).catch(() => {});
        }
      } catch (e) {
        console.warn("[VoiceOsk] VoicePredict init failed", e);
      }
    }
    // Preference already set by bindCompose; apply without persisting.
    applyOskMode();
  }

  /**
   * Soft (touch) keyboard policy for the compose field.
   * OSK on  → suppress OS virtual keyboard (inputmode=none); physical keys still type.
   * OSK off → restore normal system keyboard behavior.
   * Avoid permanent readonly — that blocks hardware keyboards.
   */
  function applySoftKeyboardPolicy(oskOn, displayInput) {
    if (!displayInput) return;
    if (oskOn) {
      displayInput.setAttribute("inputmode", "none");
      displayInput.setAttribute("virtualkeyboardpolicy", "manual");
      displayInput.removeAttribute("readonly");
      try {
        if (navigator.virtualKeyboard) {
          if (typeof navigator.virtualKeyboard.hide === "function") {
            navigator.virtualKeyboard.hide();
          }
          // Prefer overlay so layout isn’t shoved by a residual system KB.
          try { navigator.virtualKeyboard.overlaysContent = true; } catch (_) {}
        }
      } catch (_) {}
    } else {
      displayInput.removeAttribute("inputmode");
      displayInput.removeAttribute("virtualkeyboardpolicy");
      displayInput.removeAttribute("readonly");
      // System keyboard should resize / report visualViewport — not overlay.
      try {
        if (navigator.virtualKeyboard) {
          try { navigator.virtualKeyboard.overlaysContent = false; } catch (_) {}
        }
      } catch (_) {}
    }
  }

  function syncSettingsToggle(checkbox, on, allowed) {
    if (!checkbox) return;
    checkbox.checked = !!on;
    checkbox.disabled = !allowed;
    const row = checkbox.closest(".setting-toggle-row") || checkbox.parentElement;
    if (row) {
      row.hidden = !allowed;
      row.setAttribute("aria-hidden", allowed ? "false" : "true");
    }
  }

  /**
   * Apply allowed ∧ preference → DOM, soft-KB policy, chrome.
   * Never writes localStorage (preference is only persisted on explicit toggle).
   */
  function applyOskMode() {
    const allowed = oskAllowed();
    const on = allowed && !!userPrefersOsk;
    visible = on;

    if (root) {
      root.hidden = !on;
      root.classList.toggle("osk-open", on);
    }
    if (document.body) {
      document.body.classList.toggle("osk-visible", on);
      document.body.classList.toggle("osk-unavailable", !allowed);
    }

    syncSettingsToggle(opts && opts.settingsToggle, on, allowed);

    const displayInput = opts && opts.displayInput;
    applySoftKeyboardPolicy(on, displayInput);

    if (on) {
      try {
        if (navigator.virtualKeyboard && typeof navigator.virtualKeyboard.hide === "function") {
          navigator.virtualKeyboard.hide();
        }
      } catch (_) {}
      // Keys may not have a laid-out height until the panel is shown.
      requestAnimationFrame(() => {
        syncKeyRowHeight();
        recapPredictions();
      });
      refresh();
    }

    if (opts && typeof opts.onLayout === "function") {
      opts.onLayout({ oskVisible: on });
    }
  }

  /** Public: set user preference and apply (persists when bindCompose supplied lsSet). */
  function setVisible(on) {
    userPrefersOsk = !!on;
    if (opts && typeof opts.persistPref === "function") opts.persistPref(userPrefersOsk);
    applyOskMode();
  }

  function isVisible() {
    return visible;
  }

  /**
   * Wire compose field: OSK + system keyboard beforeinput + Settings toggle.
   * App supplies composeInsert (canonical typing + orthography).
   *
   * Settings checkbox:
   *   checked / OSK visible → custom board, system soft KB suppressed
   *   unchecked / OSK hidden → system soft KB allowed
   * Physical (hardware) keyboards always type into the field via beforeinput.
   */
  function bindCompose(cfg) {
    const optsIn = cfg || {};
    const {
      panel,
      settingsToggle,
      displayInput,
      getText,
      setText,
      getCaret,
      composeInsert,
      lsGet,
      lsSet,
      onChange,
      onCommand
    } = optsIn;
    if (!panel) return;

    // Default off. v2 forced the keyboard on; v3 applies the off default once,
    // then the stored checkbox wins. Phones never show the custom keyboard.
    userPrefersOsk = false;
    if (lsGet && lsSet) {
      if (lsGet(LS_OSK_V3, null) !== "1") {
        lsSet(LS_OSK_V3, "1");
        lsSet(LS_OSK, "0");
        userPrefersOsk = false;
      } else {
        userPrefersOsk = lsGet(LS_OSK, "0") === "1";
      }
    }

    mountInternal({
      root: panel,
      settingsToggle,
      displayInput,
      getText,
      setText,
      setCaret: optsIn.setCaret,
      getCaret,
      insertText: (str) => {
        if (typeof composeInsert === "function") composeInsert(str);
        else if (typeof setText === "function" && typeof getText === "function") {
          const text = getText();
          const c = getCaret ? getCaret() : { start: text.length, end: text.length };
          setText(text.slice(0, c.start) + str + text.slice(c.end), c.start + String(str).length);
        }
      },
      onChange,
      onLayout: optsIn.onLayout,
      persistPref: (pref) => {
        if (lsSet) lsSet(LS_OSK, pref ? "1" : "0");
      },
      onCommand,
      onEnter: optsIn.onEnter
    });

    if (settingsToggle) {
      settingsToggle.addEventListener("change", () => {
        if (!oskAllowed()) {
          settingsToggle.checked = false;
          return;
        }
        const next = !!settingsToggle.checked;
        // Pin when turning OSK off while the compose field is already focused,
        // so the dock tracks the rising iPad / system keyboard.
        if (!next && typeof optsIn.onSystemKeyboard === "function") {
          const active = document.activeElement;
          if (displayInput && (active === displayInput || (active && active.closest && active.closest(".bottom-dock")))) {
            optsIn.onSystemKeyboard();
          }
        }
        setVisible(next);
      });
    }

    try {
      const mq = window.matchMedia(PHONE_OSK_MQ);
      const onPhoneMq = () => applyOskMode();
      if (typeof mq.addEventListener === "function") mq.addEventListener("change", onPhoneMq);
      else if (typeof mq.addListener === "function") mq.addListener(onPhoneMq);
    } catch (_) {}

    if (displayInput) {
      // Re-assert soft-KB suppression if iOS tries to surface it while OSK is up.
      displayInput.addEventListener("focus", () => {
        if (!isVisible()) return;
        applySoftKeyboardPolicy(true, displayInput);
        try {
          if (navigator.virtualKeyboard && typeof navigator.virtualKeyboard.hide === "function") {
            navigator.virtualKeyboard.hide();
          }
        } catch (_) {}
      });

      if (typeof composeInsert === "function") {
        displayInput.addEventListener("beforeinput", (e) => {
          if (e.isComposing) return;
          if (e.inputType !== "insertText" || e.data == null || e.data === "") return;
          e.preventDefault();
          composeInsert(e.data);
        });
      }
      const onCaret = () => schedulePredict();
      displayInput.addEventListener("keyup", onCaret);
      displayInput.addEventListener("click", onCaret);
      displayInput.addEventListener("select", onCaret);
    }
  }

  global.VoiceOsk = {
    bindCompose,
    refresh,
    setVisible,
    isVisible,
    schedulePredict
  };
})(typeof window !== "undefined" ? window : globalThis);
