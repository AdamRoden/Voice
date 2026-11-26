/**
 * Link to ElevenLabs. The approval page copies a new sk_ key; this page reads
 * that clipboard when the user comes back. The OAuth code is never exchanged.
 * The PKCE challenge is only a ticket the approval page requires.
 *
 * The tab opens in the tap, before the hash await. A later tap reads the
 * clipboard, which iPad Safari only allows during a tap. Leave a localhost
 * callback tab open on the iPad.
 */
(function (global) {
  "use strict";

  const HANDOFF_CLIENT_ID = "c9c18126-5718-406a-8a12-21b69e5a888d";
  const HANDOFF_AUTHORIZE_URL = "https://elevenlabs.io/app/oauth/authorize";
  // This public client only allows the localhost callback. close.html calls
  // window.close(). The installer serves that file and fills it into the worker.
  const HANDOFF_REDIRECT_URI = "http://localhost:8484/callback";
  const HANDOFF_SCOPES = ["text_to_speech", "voices_read", "user_read"];
  const QUICKSTART_URL = "https://elevenlabs.io/app/api/api-keys?quickstart=true";
  const PENDING_KEY = "aac_eleven_handoff";
  const HANDOFF_MARKERS = {
    "elevenlabs:not_permitted": "not_permitted",
    "elevenlabs:not_available": "not_available",
    "elevenlabs:failed": "failed"
  };

  const STATUS_SIGN_IN = "Sign in on the ElevenLabs tab and tap Authorize. Then come back to this page. Leave a localhost page open if you see one.";
  const STATUS_QUICKSTART = "On the ElevenLabs tab, create a key and copy it. Come back here and tap Link to ElevenLabs (Free) again.";
  const STATUS_BLOCKED = "The browser blocked the new tab. Tap Open ElevenLabs, approve the key, then come back and tap Link to ElevenLabs (Free) again.";
  const STATUS_LOOKING = "Looking for the copied key…";
  const STATUS_MISSING = "No key on the clipboard yet. Finish Authorize on the ElevenLabs tab, come back, and tap Link to ElevenLabs (Free) again.";
  const STATUS_NOT_PERMITTED = "This ElevenLabs login can't create keys. Ask a workspace admin, or paste a key below.";
  const STATUS_MISS = "ElevenLabs did not copy a key. Create one on the key page and copy it, then come back to this page.";
  const STATUS_TAP_SAVE = "Tap Link to ElevenLabs (Free) again and allow Paste. That saves the copied key.";

  function bytesToBase64Url(bytes) {
    let binary = "";
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }

  /** Clipboard shape the ElevenLabs approval page writes for a new key. */
  function isHandoffKey(text) {
    return /^sk_[0-9a-f]{20,}[0-9a-z_]*$/.test(text);
  }

  /**
   * @param {string} text
   * @returns {{ type: "key", key: string } | { type: "not_permitted" | "not_available" | "failed" | "nothing" }}
   */
  function classifyHandoffClip(text) {
    const value = String(text || "").trim();
    if (isHandoffKey(value)) return { type: "key", key: value };
    const marker = HANDOFF_MARKERS[value];
    if (marker) return { type: marker };
    return { type: "nothing" };
  }

  function buildHandoffAuthorizeUrl(challenge, state) {
    const url = new URL(HANDOFF_AUTHORIZE_URL);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", HANDOFF_CLIENT_ID);
    url.searchParams.set("redirect_uri", HANDOFF_REDIRECT_URI);
    url.searchParams.set("scope", HANDOFF_SCOPES.join(" "));
    url.searchParams.set("state", state);
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("key_handoff", "clipboard");
    return url.toString();
  }

  async function createHandoffUrl() {
    const cryptoObj = global.crypto;
    if (!cryptoObj || typeof cryptoObj.getRandomValues !== "function") return null;
    const subtle = cryptoObj.subtle;
    if (!subtle || typeof subtle.digest !== "function") return null;
    const verifierBytes = cryptoObj.getRandomValues(new Uint8Array(32));
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(bytesToBase64Url(verifierBytes)));
    const challenge = bytesToBase64Url(new Uint8Array(digest));
    const state = bytesToBase64Url(cryptoObj.getRandomValues(new Uint8Array(16)));
    return buildHandoffAuthorizeUrl(challenge, state);
  }

  async function handoffTarget() {
    try {
      const url = await createHandoffUrl();
      if (url) return url;
    } catch (_) {}
    return QUICKSTART_URL;
  }

  function markPending() {
    try { global.sessionStorage.setItem(PENDING_KEY, "1"); } catch (_) {}
  }

  function clearPending() {
    try { global.sessionStorage.removeItem(PENDING_KEY); } catch (_) {}
  }

  function isPending() {
    try { return global.sessionStorage.getItem(PENDING_KEY) === "1"; } catch (_) { return false; }
  }

  /**
   * @param {{
   *   $: (id: string) => HTMLElement|null,
   *   onKey: (key: string) => void|Promise<void>
   * }} deps
   */
  function create(deps) {
    const $ = deps && deps.$;
    const onKey = deps && deps.onKey;
    if (typeof $ !== "function" || typeof onKey !== "function") {
      throw new Error("AacElevenHandoff requires $ and onKey");
    }

    /** @type {null | { popup: Window|null, onReturn: () => void, onPaste: (e: ClipboardEvent) => void }} */
    let armed = null;
    let busy = false;
    let opening = false;
    let reading = false;

    function setStatus(text) {
      const el = $("api-key-handoff-status");
      if (!el) return;
      if (!text) {
        el.hidden = true;
        el.textContent = "";
        return;
      }
      el.hidden = false;
      el.textContent = text;
    }

    function setOpenLink(url) {
      const open = $("api-key-handoff-open");
      if (!open) return;
      if (!url) {
        open.hidden = true;
        open.removeAttribute("href");
        return;
      }
      open.href = url;
      open.hidden = false;
    }

    function detach(current) {
      global.document.removeEventListener("visibilitychange", current.onReturn);
      global.window.removeEventListener("focus", current.onReturn);
      $("api-key-input")?.removeEventListener("paste", current.onPaste);
    }

    /** Drop listeners. The saved attempt stays until abandon or finish. */
    function stop() {
      const current = armed;
      armed = null;
      if (current) detach(current);
      setOpenLink("");
    }

    function abandon() {
      stop();
      clearPending();
    }

    function arm(popup) {
      const previous = armed;
      if (previous) detach(previous);
      // focus: the desktop popup closed. visibilitychange: an iPad tab switch.
      const onReturn = () => {
        if (!armed || global.document.visibilityState === "hidden") return;
        pull().then((found) => {
          if (found !== "denied" || !armed || busy || opening) return;
          setStatus(STATUS_TAP_SAVE);
        });
      };
      const onPaste = (e) => {
        const text = e.clipboardData && e.clipboardData.getData("text");
        const clip = classifyHandoffClip(text);
        if (clip.type !== "key") return;
        e.preventDefault();
        deliverKey(clip.key);
      };
      armed = { popup: popup || null, onReturn, onPaste };
      markPending();
      global.document.addEventListener("visibilitychange", onReturn);
      global.window.addEventListener("focus", onReturn);
      $("api-key-input")?.addEventListener("paste", onPaste);
    }

    function restorePendingStatus() {
      setStatus(isPending() ? STATUS_TAP_SAVE : "");
    }

    async function readClipboard() {
      try {
        const clipboard = global.navigator.clipboard;
        if (!clipboard || typeof clipboard.readText !== "function") return null;
        return await clipboard.readText();
      } catch (_) {
        return null;
      }
    }

    async function clearClipboard(key) {
      if (!key) return;
      const clipboard = global.navigator.clipboard;
      if (!clipboard || !clipboard.readText || !clipboard.writeText) return;
      const current = await clipboard.readText();
      if (String(current || "").trim() !== key) return;
      await clipboard.writeText("");
    }

    async function deliverKey(key) {
      if (busy) return;
      busy = true;
      try {
        await onKey(key);
      } finally {
        busy = false;
      }
    }

    function explainMiss(type, popup) {
      const live = popup && !popup.closed ? popup : null;
      if (type === "not_permitted") {
        abandon();
        setStatus(STATUS_NOT_PERMITTED);
        return;
      }
      stop();
      let opened = false;
      if (live) {
        try {
          live.location.href = QUICKSTART_URL;
          opened = true;
        } catch (_) {}
      }
      if (!opened) setOpenLink(QUICKSTART_URL);
      arm(opened ? live : null);
      setStatus(STATUS_MISS);
    }

    /**
     * @returns {Promise<"saved" | "marker" | "empty" | "denied" | "idle">}
     */
    async function pull() {
      if (!armed || busy || reading) return "idle";
      reading = true;
      try {
        const text = await readClipboard();
        if (!armed || busy) return "idle";
        if (text == null) return "denied";
        const clip = classifyHandoffClip(text);
        if (clip.type === "key") {
          await deliverKey(clip.key);
          return "saved";
        }
        if (clip.type === "nothing") return "empty";
        explainMiss(clip.type, armed ? armed.popup : null);
        return "marker";
      } finally {
        reading = false;
      }
    }

    /** Open a blank tab in this tap, then send it to ElevenLabs. */
    async function begin() {
      const popup = global.window.open("about:blank", "aac-elevenlabs-key");
      const opened = !!(popup && !popup.closed);
      const target = await handoffTarget();
      const oauth = target.indexOf(HANDOFF_AUTHORIZE_URL) === 0;
      if (!opened) {
        arm(null);
        setOpenLink(target);
        setStatus(STATUS_BLOCKED);
        return;
      }
      let moved = false;
      try {
        popup.location.href = target;
        moved = true;
      } catch (_) {}
      arm(popup);
      if (moved) setOpenLink("");
      else setOpenLink(target);
      setStatus(oauth ? STATUS_SIGN_IN : STATUS_QUICKSTART);
    }

    /** Read the clipboard from this tap. Do not open another tab. */
    async function resume() {
      if (!armed) arm(null);
      setStatus(STATUS_LOOKING);
      const found = await pull();
      if (found === "saved" || found === "marker" || !armed) return;
      if (found === "denied") {
        setStatus(STATUS_TAP_SAVE);
        return;
      }
      if (found !== "empty") return;
      const popup = armed.popup;
      if (!(popup && !popup.closed)) setOpenLink(await handoffTarget());
      setStatus(STATUS_MISSING);
    }

    /**
     * First tap opens ElevenLabs. A later tap reads the copied key.
     * Progress stays in the status line. The button label does not change.
     */
    async function activate() {
      if (busy || opening) return;
      opening = true;
      try {
        if (armed || isPending()) await resume();
        else await begin();
      } finally {
        opening = false;
      }
    }

    async function finish(key) {
      const popup = armed && armed.popup;
      const wasPending = !!armed || isPending();
      stop();
      clearPending();
      if (popup && !popup.closed) {
        try { popup.close(); } catch (_) {}
      }
      if (!wasPending) return;
      try { await clearClipboard(key); } catch (_) {}
    }

    return {
      activate,
      stop,
      abandon,
      finish,
      setStatus,
      clearClipboard,
      restorePendingStatus
    };
  }

  const api = { create };
  global.AacElevenHandoff = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
