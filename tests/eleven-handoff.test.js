"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const nodeCrypto = require("crypto");
const vm = require("vm");

let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log("ok  " + name);
  } catch (err) {
    failed += 1;
    console.error("FAIL " + name);
    console.error(err && err.stack || err);
  }
}

function b64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function loadPage(byte) {
  const opened = [];
  const store = new Map();
  const status = { hidden: true, textContent: "" };
  const openLink = {
    hidden: true,
    href: "",
    removeAttribute() { this.href = ""; }
  };
  const input = {
    addEventListener() {},
    removeEventListener() {}
  };
  const listeners = { document: {}, window: {} };
  function listen(bag) {
    return (type, fn) => {
      bag[type] = bag[type] || [];
      bag[type].push(fn);
    };
  }
  function unlisten(bag) {
    return (type, fn) => {
      bag[type] = (bag[type] || []).filter((item) => item !== fn);
    };
  }
  const win = {
    document: {
      visibilityState: "visible",
      addEventListener: listen(listeners.document),
      removeEventListener: unlisten(listeners.document)
    },
    navigator: {
      clipboard: {
        readText() { return Promise.resolve(""); },
        writeText() { return Promise.resolve(); }
      }
    },
    sessionStorage: {
      getItem(key) { return store.has(key) ? store.get(key) : null; },
      setItem(key, value) { store.set(key, String(value)); },
      removeItem(key) { store.delete(key); }
    },
    crypto: {
      getRandomValues(arr) {
        arr.fill(byte);
        return arr;
      },
      subtle: {
        async digest(_alg, data) {
          const hash = nodeCrypto.createHash("sha256").update(Buffer.from(data)).digest();
          return hash.buffer.slice(hash.byteOffset, hash.byteOffset + hash.byteLength);
        }
      }
    },
    open(url) {
      const popup = { closed: false, location: { href: "" }, close() { this.closed = true; } };
      opened.push({ url, popup });
      return popup;
    },
    addEventListener: listen(listeners.window),
    removeEventListener: unlisten(listeners.window)
  };
  win.window = win;
  const sandbox = {
    window: win,
    module: { exports: {} },
    console,
    URL,
    TextEncoder,
    Uint8Array,
    Uint32Array,
    DataView,
    btoa,
    Promise
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/eleven-handoff.js"), "utf8"), sandbox);
  function $(id) {
    if (id === "api-key-handoff-status") return status;
    if (id === "api-key-handoff-open") return openLink;
    if (id === "api-key-input") return input;
    return null;
  }
  return {
    Handoff: sandbox.module.exports,
    opened,
    listeners,
    status,
    openLink,
    $,
    store,
    win
  };
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

(async () => {
  await test("the first tap opens a blank tab before the hash, then sends it to ElevenLabs", async () => {
    const page = loadPage(7);
    const handoff = page.Handoff.create({ $: page.$, onKey() {} });
    let reads = 0;
    page.win.navigator.clipboard.readText = () => {
      reads += 1;
      return Promise.resolve("");
    };
    const pending = handoff.activate();
    assert.strictEqual(page.opened.length, 1);
    assert.strictEqual(page.opened[0].url, "about:blank");
    assert.strictEqual(page.opened[0].popup.location.href, "");
    assert.strictEqual(reads, 0);
    await pending;
    const parsed = new URL(page.opened[0].popup.location.href);
    const verifier = b64url(Buffer.alloc(32, 7));
    const challenge = b64url(nodeCrypto.createHash("sha256").update(verifier).digest());
    assert.strictEqual(parsed.origin + parsed.pathname, "https://elevenlabs.io/app/oauth/authorize");
    assert.strictEqual(parsed.searchParams.get("code_challenge"), challenge);
    assert.strictEqual(parsed.searchParams.get("code_challenge_method"), "S256");
    assert.strictEqual(parsed.searchParams.get("redirect_uri"), "http://localhost:8484/callback");
    assert.strictEqual(parsed.searchParams.get("key_handoff"), "clipboard");
    assert.strictEqual(parsed.searchParams.get("client_id"), "c9c18126-5718-406a-8a12-21b69e5a888d");
    assert.strictEqual(parsed.searchParams.get("state"), b64url(Buffer.alloc(16, 7)));
    assert.ok(page.status.textContent.indexOf("tap Authorize") !== -1);
    assert.ok(page.status.textContent.indexOf("Leave a localhost page open") !== -1);
    assert.strictEqual(page.store.get("aac_eleven_handoff"), "1");
  });

  await test("a later tap reads the clipboard and does not open another tab", async () => {
    const page = loadPage(4);
    const keys = [];
    const key = "sk_" + "ab".repeat(24);
    const handoff = page.Handoff.create({
      $: page.$,
      onKey(value) { keys.push(value); }
    });
    await handoff.activate();
    page.opened[0].popup.closed = true;
    let reads = 0;
    page.win.navigator.clipboard.readText = () => {
      reads += 1;
      return Promise.resolve(key);
    };
    const pending = handoff.activate();
    assert.strictEqual(reads, 1);
    assert.strictEqual(page.opened.length, 1);
    await pending;
    assert.deepStrictEqual(keys, [key]);
  });

  await test("a reloaded page still reads the copied key", async () => {
    const page = loadPage(4);
    const keys = [];
    const key = "sk_" + "cd".repeat(24);
    const first = page.Handoff.create({ $: page.$, onKey() {} });
    await first.activate();
    first.stop();
    assert.strictEqual(page.store.get("aac_eleven_handoff"), "1");
    page.win.navigator.clipboard.readText = () => Promise.resolve(key);
    const second = page.Handoff.create({
      $: page.$,
      onKey(value) { keys.push(value); }
    });
    second.restorePendingStatus();
    assert.ok(page.status.textContent.indexOf("allow Paste") !== -1);
    const pending = second.activate();
    assert.strictEqual(page.opened.length, 1);
    await pending;
    assert.deepStrictEqual(keys, [key]);
  });

  await test("a refused clipboard read asks for Paste", async () => {
    const page = loadPage(4);
    const handoff = page.Handoff.create({ $: page.$, onKey() {} });
    await handoff.activate();
    page.win.navigator.clipboard.readText = () => Promise.reject(new Error("NotAllowedError"));
    await handoff.activate();
    assert.strictEqual(page.opened.length, 1);
    assert.ok(page.status.textContent.indexOf("allow Paste") !== -1);
  });

  await test("coming back with an empty clipboard keeps the sign-in instructions", async () => {
    const page = loadPage(4);
    const handoff = page.Handoff.create({ $: page.$, onKey() {} });
    await handoff.activate();
    const instructions = page.status.textContent;
    page.win.navigator.clipboard.readText = () => Promise.resolve("");
    page.listeners.window.focus.forEach((fn) => fn());
    page.listeners.document.visibilitychange.forEach((fn) => fn());
    await flush();
    assert.strictEqual(page.status.textContent, instructions);
    assert.strictEqual(page.opened.length, 1);
  });

  await test("coming back when Paste is blocked tells the user to tap again", async () => {
    const page = loadPage(4);
    const handoff = page.Handoff.create({ $: page.$, onKey() {} });
    await handoff.activate();
    page.win.navigator.clipboard.readText = () => Promise.reject(new Error("NotAllowedError"));
    page.listeners.window.focus.forEach((fn) => fn());
    await flush();
    assert.ok(page.status.textContent.indexOf("allow Paste") !== -1);
  });

  await test("an empty clipboard with a dead tab offers the open link", async () => {
    const page = loadPage(4);
    const handoff = page.Handoff.create({ $: page.$, onKey() {} });
    await handoff.activate();
    page.opened[0].popup.closed = true;
    page.win.navigator.clipboard.readText = () => Promise.resolve("not a key");
    await handoff.activate();
    assert.strictEqual(page.opened.length, 1);
    assert.strictEqual(page.openLink.hidden, false);
    assert.ok(page.openLink.href.indexOf("https://elevenlabs.io/app/oauth/authorize?") === 0);
    assert.ok(page.status.textContent.indexOf("No key on the clipboard") === 0);
  });

  await test("cancel clears the saved attempt and stop does not", async () => {
    const page = loadPage(4);
    const handoff = page.Handoff.create({ $: page.$, onKey() {} });
    await handoff.activate();
    handoff.stop();
    assert.strictEqual(page.store.get("aac_eleven_handoff"), "1");
    handoff.abandon();
    assert.strictEqual(page.store.has("aac_eleven_handoff"), false);
  });

  if (failed) {
    console.error(failed + " failed");
    process.exit(1);
  }
})();
