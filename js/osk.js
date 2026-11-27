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
 * Prediction-row Left and Right call host setCaret and do not record undo.
 * Keystrokes do not schedule here — they go through setText via composeInsert.
 *
 * Layout matches Gazer's compose keyboard. One frame, four faces in FACES.
 * Edit is omitted: Delete (forward) sits in that slot, left of q.
 * Backspace-word sits right of the apostrophe (Gazer's BackMany).
 * Command sits in the Actions slot. 123? / ABC keeps Shift latched.
 * Per-row --row-units from JS, using Gazer's column weights.
 */
(function (global) {
  "use strict";

  /* ---- key descriptors: { ch, u? } | { action, label|icon, u? } ---- */
  /** Gazer's compose column weights (letter unit = 1). Each row stretches alone. */
  const U = {
    shift: 1.4,
    edge: 0.9, // minus / underscore, beside backspace
    bksp: 1.1,
    narrow: 0.9, // z x c v, and the four keys in that slot on symbols
    space: 1.4,
    punct: 0.9,
    enter: 1.2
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
  function keysOf(s, u) {
    return String(s).split("").map((c) => (u != null && u !== 1 ? ch(c, u) : ch(c)));
  }
  function row(keys) {
    return { keys: keys || [] };
  }
  function keyU(k) {
    return typeof k.u === "number" ? k.u : 1;
  }

  /**
   * Variable slots only. [unshifted, shifted].
   * Shared chrome (delete, backspace, word-backspace, punct, command) is layoutFace.
   */
  const FACES = {
    letters: {
      sym: "123?",
      top: ["qwertyuiop", "QWERTYUIOP"],
      mid: ["asdfghjkl", "ASDFGHJKL"],
      lowL: ["zxcv", "ZXCV"],
      lowR: ["bnm", "BNM"]
    },
    symbols: {
      sym: "ABC",
      top: ["1234567890", "!@#$%^&*()"],
      mid: ["@#$%^&*()", "`~£€·—°|\\"],
      lowL: ["{}[]", "¿¡<>"],
      lowR: ["=+/", "=+/"]
    }
  };

  function slot(spec, key, shift) {
    return spec[key][shift ? 1 : 0];
  }

  /** Three rows. Shift punctuation is the same on letters and symbols. */
  function layoutFace(shift, spec) {
    return [
      row([
        actIcon("delete", "backspace"),
        ...keysOf(slot(spec, "top", shift)),
        ch(shift ? "_" : "-", U.edge),
        actIcon("backspace", "backspace", U.bksp)
      ]),
      row([
        actIcon("shift", "shift", U.shift),
        ...keysOf(slot(spec, "mid", shift)),
        ch(shift ? ":" : ";", U.punct),
        ch(shift ? "\"" : "'", U.punct),
        actIcon("backspaceWord", "backspace")
      ]),
      row([
        actIcon("ctrl", "keyboard_command_key"),
        act("symbols", spec.sym),
        ...keysOf(slot(spec, "lowL", shift), U.narrow),
        actIcon("space", "space_bar", U.space),
        ...keysOf(slot(spec, "lowR", shift)),
        ch(shift ? "?" : ",", U.punct),
        ch(shift ? "!" : ".", U.punct),
        actIcon("enter", "keyboard_return", U.enter)
      ])
    ];
  }

  function currentLayout() {
    return layoutFace(isShift, isSymbol ? FACES.symbols : FACES.letters);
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

  /** Undo and redo, left of the word chips. Same host methods as the hotkeys. */
  const PRED_HIST = [
    { id: "undo", icon: "undo", label: "Undo" },
    { id: "redo", icon: "redo", label: "Redo" }
  ];

  /**
   * Caret cluster after the word chips. Ligatures match Gazer's compose
   * prediction arrows: arrowWest and arrowEast.
   */
  const PRED_NAV = [
    { dir: "left", icon: "west", label: "Move left" },
    { dir: "right", icon: "east", label: "Move right" }
  ];

  let opts = null;
  let root = null;
  let predRow = null;
  let predChips = null;
  let predHist = null;
  let predNav = null;
  let undoBtn = null;
  let redoBtn = null;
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
    delete: "Delete",
    backspace: "Backspace",
    backspaceWord: "Delete previous word",
    enter: "Speak",
    symbols: "Symbols"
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
      if (action === "backspaceWord") {
        const mark = el("span", "material-symbols-outlined osk-key-mark", "chevron_left");
        mark.setAttribute("aria-hidden", "true");
        b.appendChild(mark);
      }
      const span = el("span", "material-symbols-outlined", icon);
      span.setAttribute("aria-hidden", "true");
      b.appendChild(span);
    } else if (label != null) {
      b.textContent = label;
    }
    if (action && ACTION_ARIA[action]) b.setAttribute("aria-label", ACTION_ARIA[action]);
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
      doBackspace();
      consumeModifiers();
    },
    delete() {
      doDelete();
      consumeModifiers();
    },
    backspaceWord() {
      if (typeof opts.onCommand === "function") opts.onCommand("backspace");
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
      renderKeys();
    },
    space() {
      insert(" ");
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

  function readCaret(text) {
    const len = text.length;
    const caret = opts && opts.getCaret ? opts.getCaret() : { start: len, end: len };
    let start = Number.isFinite(caret.start) ? caret.start : len;
    let end = Number.isFinite(caret.end) ? caret.end : start;
    start = Math.max(0, Math.min(start, len));
    end = Math.max(0, Math.min(end, len));
    if (start > end) {
      const swap = start;
      start = end;
      end = swap;
    }
    return { start, end };
  }

  /** Drop [from, to) and leave the caret at `caret`. No-op when the span is empty. */
  function deleteSpan(from, to, caret) {
    if (!opts || typeof opts.getText !== "function" || typeof opts.setText !== "function") return;
    if (from === to) return;
    const text = opts.getText();
    opts.setText(text.slice(0, from) + text.slice(to), caret);
    if (opts.onChange) opts.onChange();
  }

  function doBackspace() {
    const text = opts && opts.getText ? opts.getText() : "";
    const { start, end } = readCaret(text);
    if (start !== end) deleteSpan(start, end, start);
    else if (start > 0) deleteSpan(start - 1, start, start - 1);
  }

  /** Forward delete. Selection, or the character after the caret. */
  function doDelete() {
    const text = opts && opts.getText ? opts.getText() : "";
    const { start, end } = readCaret(text);
    if (start !== end) deleteSpan(start, end, start);
    else if (end < text.length) deleteSpan(end, end + 1, end);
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
   * Caret-only. Left and Right step one character, or collapse a selection
   * to its near or far edge. Does not record undo.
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
    if (dir === "left") pos = start !== end ? lo : Math.max(0, lo - 1);
    else if (dir === "right") pos = start !== end ? hi : Math.min(len, hi + 1);
    else return;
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

  function histEnabled(id) {
    if (!opts) return false;
    if (id === "undo") return typeof opts.canUndo === "function" && !!opts.canUndo();
    if (id === "redo") return typeof opts.canRedo === "function" && !!opts.canRedo();
    return false;
  }

  function syncHistButtons() {
    if (undoBtn) undoBtn.disabled = !histEnabled("undo");
    if (redoBtn) redoBtn.disabled = !histEnabled("redo");
  }

  function makeHistButton(spec) {
    const b = el("button", "osk-pred-nav-btn");
    b.type = "button";
    b.dataset.hist = spec.id;
    b.setAttribute("aria-label", spec.label);
    b.title = spec.label;
    const icon = el("span", "material-symbols-outlined", spec.icon);
    icon.setAttribute("aria-hidden", "true");
    b.appendChild(icon);
    b.addEventListener("pointerdown", (e) => e.preventDefault());
    b.addEventListener("click", () => {
      const fn = opts && opts[spec.id];
      if (typeof fn !== "function" || !histEnabled(spec.id)) return;
      fn();
      syncHistButtons();
    });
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
    syncHistButtons();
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
    predHist = el("div", "osk-pred-nav");
    predHist.setAttribute("role", "group");
    predHist.setAttribute("aria-label", "Undo and redo");
    undoBtn = makeHistButton(PRED_HIST[0]);
    redoBtn = makeHistButton(PRED_HIST[1]);
    predHist.appendChild(undoBtn);
    predHist.appendChild(redoBtn);
    predNav = el("div", "osk-pred-nav");
    predNav.setAttribute("role", "group");
    predNav.setAttribute("aria-label", "Move the caret");
    for (let i = 0; i < PRED_NAV.length; i++) {
      predNav.appendChild(makePredNavButton(PRED_NAV[i]));
    }
    predRow.appendChild(predHist);
    predRow.appendChild(predChips);
    predRow.appendChild(predNav);
    syncHistButtons();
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
      undo: optsIn.undo,
      redo: optsIn.redo,
      canUndo: optsIn.canUndo,
      canRedo: optsIn.canRedo,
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
