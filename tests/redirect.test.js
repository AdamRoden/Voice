"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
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

function loadRedirect() {
  const sandbox = { URL, decodeURIComponent };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(fs.readFileSync(path.join(root, "redirect.js"), "utf8"), sandbox, {
    filename: "redirect.js"
  });
  return sandbox.VoiceRedirect;
}

const HANDOFF_QUERY = "?response_type=code&client_id=c9c18126-5718-406a-8a12-21b69e5a888d&redirect_uri=http%3A%2F%2Flocalhost%3A8484%2Fcallback&scope=text_to_speech+voices_read+user_read&state=abc&code_challenge=xyz&code_challenge_method=S256&key_handoff=clipboard";

(async function main() {
  const api = loadRedirect();

  await test("root, trailing slash, and index keep the query and hash", () => {
    assert.strictEqual(
      api.mapVoiceUrl("https://adamroden.github.io/Voice/"),
      "https://adamroden.github.io/Gazer/app/"
    );
    assert.strictEqual(
      api.mapVoiceUrl("https://adamroden.github.io/Voice"),
      "https://adamroden.github.io/Gazer/app/"
    );
    assert.strictEqual(
      api.mapVoiceUrl("https://adamroden.github.io/Voice/index.html?x=1#/settings"),
      "https://adamroden.github.io/Gazer/app/index.html?x=1#/settings"
    );
    assert.strictEqual(
      api.mapVoiceUrl("https://adamroden.github.io/Voice/#/voice"),
      "https://adamroden.github.io/Gazer/app/#/voice"
    );
  });

  await test("paths that exist in gazer-web keep the same rest", () => {
    assert.strictEqual(
      api.mapVoiceUrl("https://adamroden.github.io/Voice/js/app.js?v=2#top"),
      "https://adamroden.github.io/Gazer/app/js/app.js?v=2#top"
    );
    assert.strictEqual(
      api.mapVoiceUrl("https://adamroden.github.io/Voice/css/app.css"),
      "https://adamroden.github.io/Gazer/app/css/app.css"
    );
    assert.strictEqual(
      api.mapVoiceUrl("https://adamroden.github.io/Voice/data/word-class-10k.json.gz"),
      "https://adamroden.github.io/Gazer/app/data/word-class-10k.json.gz"
    );
    assert.strictEqual(
      api.mapVoiceUrl("https://adamroden.github.io/Voice/eleven-callback/close.html" + HANDOFF_QUERY + "#done"),
      "https://adamroden.github.io/Gazer/app/eleven-callback/close.html" + HANDOFF_QUERY + "#done"
    );
  });

  await test("removed and unknown paths fall back to the app and keep the query and hash", () => {
    assert.strictEqual(api.GAZER_FILES["chess.html"], undefined);
    assert.strictEqual(api.GAZER_FILES["grok.html"], undefined);
    assert.strictEqual(api.GAZER_FILES["js/piper.js"], undefined);
    assert.strictEqual(
      api.mapVoiceUrl("https://adamroden.github.io/Voice/chess.html?keep=1#h"),
      "https://adamroden.github.io/Gazer/app/?keep=1#h"
    );
    assert.strictEqual(
      api.mapVoiceUrl("https://adamroden.github.io/Voice/grok.html" + HANDOFF_QUERY + "#/settings"),
      "https://adamroden.github.io/Gazer/app/" + HANDOFF_QUERY + "#/settings"
    );
    assert.strictEqual(
      api.mapVoiceUrl("https://adamroden.github.io/Voice/js/piper.js#/voice"),
      "https://adamroden.github.io/Gazer/app/#/voice"
    );
    assert.strictEqual(
      api.mapVoiceUrl("https://adamroden.github.io/Voice/js/?x=1#z"),
      "https://adamroden.github.io/Gazer/app/?x=1#z"
    );
    assert.strictEqual(
      api.mapVoiceUrl("https://adamroden.github.io/Voice/missing/page?q=1#z"),
      "https://adamroden.github.io/Gazer/app/?q=1#z"
    );
  });

  await test("handoff query text is copied through unchanged", () => {
    const mapped = api.mapVoiceUrl("https://adamroden.github.io/Voice/" + HANDOFF_QUERY);
    const query = mapped.slice(mapped.indexOf("?"), mapped.indexOf("#") === -1 ? undefined : mapped.indexOf("#"));
    assert.strictEqual(query, HANDOFF_QUERY);
    assert.ok(query.includes("redirect_uri=http%3A%2F%2Flocalhost%3A8484%2Fcallback"));
    assert.ok(query.includes("key_handoff=clipboard"));
    assert.ok(query.includes("code_challenge_method=S256"));
  });

  await test("targets stay on the Gazer app origin", () => {
    const samples = [
      "https://adamroden.github.io/Voice/js/app.js%3F@evil.example/index.html",
      "https://adamroden.github.io/Voice/foo/../../secret",
      "https://adamroden.github.io/Voice/%2e%2e/%2e%2e/evil",
      "https://adamroden.github.io/Voice/js/..%2F..%2Fevil.html?x=1#h",
      "https://evil.example/Voice/index.html?x=1#a"
    ];
    samples.forEach((href) => {
      const mapped = api.mapVoiceUrl(href);
      assert.ok(mapped.startsWith("https://adamroden.github.io/Gazer/app"), mapped);
      assert.strictEqual(mapped.indexOf("evil"), -1, mapped);
    });
  });

  await test("cache filter deletes the Piper cache and leaves shared shells", () => {
    assert.strictEqual(api.VOICE_SHELL_CACHE_NAMES.length, 50);
    assert.ok(api.VOICE_SHELL_CACHE_NAMES.includes("aac-workspace-v1"));
    assert.ok(api.VOICE_SHELL_CACHE_NAMES.includes("aac-workspace-v121"));
    api.VOICE_SHELL_CACHE_NAMES.forEach((name) => {
      assert.strictEqual(api.isVoiceOwnedCache(name), true, name);
      assert.strictEqual(api.shouldDeleteCache(name), false, name);
      assert.ok(name.indexOf("aac-workspace-") === 0, name);
    });
    assert.strictEqual(api.shouldDeleteCache("aac-piper-models-v1"), true);
    assert.strictEqual(api.shouldDeleteCache("aac-piper-models-v2"), false);
    assert.strictEqual(api.shouldDeleteCache("aac-piper-"), false);
    assert.strictEqual(api.shouldDeleteCache("aac-workspace-v999"), false);
    assert.strictEqual(api.shouldDeleteCache("aac-workspace-"), false);
    assert.strictEqual(api.shouldDeleteCache("gazer-web-v1"), false);
    assert.strictEqual(api.shouldDeleteCache("gazer-web-v2"), false);
    assert.strictEqual(api.shouldDeleteCache("gazer-web-"), false);
    assert.strictEqual(api.shouldDeleteCache("gazer-web-anything"), false);
    assert.strictEqual(api.shouldDeleteCache("other-cache"), false);
    assert.strictEqual(api.shouldDeleteCache(""), false);
    assert.strictEqual(api.shouldDeleteCache(null), false);
  });

  await test("service worker activate deletes only the Piper cache and redirects clients", async () => {
    const deleted = [];
    const navigated = [];
    let unregistered = false;
    let skipped = false;
    let claimed = false;
    const listeners = {};
    const sandbox = {
      console,
      URL,
      Promise,
      decodeURIComponent
    };
    sandbox.globalThis = sandbox;
    sandbox.self = sandbox;
    sandbox.caches = {
      keys() {
        return Promise.resolve([
          "aac-workspace-v121",
          "aac-workspace-v1",
          "aac-workspace-v97",
          "aac-piper-models-v1",
          "aac-piper-models-v2",
          "gazer-web-v1",
          "gazer-web-extra",
          "other-cache"
        ]);
      },
      delete(key) {
        deleted.push(key);
        return Promise.resolve(true);
      }
    };
    sandbox.clients = {
      claim() {
        claimed = true;
        return Promise.resolve();
      },
      matchAll() {
        return Promise.resolve([
          {
            url: "https://adamroden.github.io/Voice/chess.html?keep=1#/settings",
            navigate(url) {
              navigated.push(url);
              return Promise.resolve(null);
            }
          },
          {
            url: "https://adamroden.github.io/Voice/js/app.js" + HANDOFF_QUERY + "#/voice",
            navigate(url) {
              navigated.push(url);
              return Promise.resolve(null);
            }
          }
        ]);
      }
    };
    sandbox.registration = {
      unregister() {
        unregistered = true;
        return Promise.resolve(true);
      }
    };
    sandbox.skipWaiting = () => {
      skipped = true;
      return Promise.resolve();
    };
    sandbox.addEventListener = (type, fn) => {
      listeners[type] = fn;
    };
    sandbox.importScripts = (spec) => {
      assert.strictEqual(spec, "./redirect.js");
      vm.runInContext(fs.readFileSync(path.join(root, "redirect.js"), "utf8"), vm.createContext(sandbox), {
        filename: "redirect.js"
      });
    };
    vm.runInContext(fs.readFileSync(path.join(root, "sw.js"), "utf8"), vm.createContext(sandbox), {
      filename: "sw.js"
    });
    assert.strictEqual(typeof listeners.fetch, "undefined");
    const installWait = [];
    listeners.install({ waitUntil(p) { installWait.push(p); } });
    await Promise.all(installWait);
    assert.strictEqual(skipped, true);
    const activateWait = [];
    listeners.activate({ waitUntil(p) { activateWait.push(p); } });
    await Promise.all(activateWait);
    assert.deepStrictEqual(deleted, ["aac-piper-models-v1"]);
    assert.strictEqual(claimed, true);
    assert.deepStrictEqual(navigated, [
      "https://adamroden.github.io/Gazer/app/?keep=1#/settings",
      "https://adamroden.github.io/Gazer/app/js/app.js" + HANDOFF_QUERY + "#/voice"
    ]);
    assert.strictEqual(unregistered, true);
  });

  await test("redirect pages agree and carry the required tags", () => {
    const index = fs.readFileSync(path.join(root, "index.html"), "utf8");
    const missing = fs.readFileSync(path.join(root, "404.html"), "utf8");
    assert.strictEqual(index, missing);
    assert.ok(index.includes('name="robots" content="noindex"'));
    assert.ok(index.includes('rel="canonical"'));
    assert.ok(index.includes("http-equiv=\"refresh\"") || index.includes("httpEquiv"));
    assert.ok(index.includes("location.replace"));
    assert.ok(index.includes('id="continue"'));
    assert.ok(index.includes("https://adamroden.github.io/Gazer/app/"));
    assert.ok(index.includes("/Voice/sw.js"));
    assert.ok(index.includes("/Voice/redirect.js"));
    assert.ok(!index.includes("localStorage"));
    assert.ok(!index.includes("indexedDB"));
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.webmanifest"), "utf8"));
    assert.strictEqual(manifest.start_url, "/Gazer/app/");
    assert.strictEqual(manifest.scope, "/");
    assert.strictEqual(manifest.id, "/Voice/index.html");
    assert.ok(!fs.readFileSync(path.join(root, "redirect.js"), "utf8").includes("localStorage"));
    assert.ok(!fs.readFileSync(path.join(root, "redirect.js"), "utf8").includes("indexedDB"));
    const worker = fs.readFileSync(path.join(root, "sw.js"), "utf8");
    assert.ok(worker.includes("skipWaiting"));
    assert.ok(worker.includes("unregister"));
    assert.ok(!worker.includes("addEventListener(\"fetch\""));
    assert.ok(!worker.includes("localStorage"));
    assert.ok(!worker.includes("indexedDB"));
  });

  if (failed) {
    console.error(failed + " failed");
    process.exit(1);
  }
  console.log("all passed");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
