/* Maps https://adamroden.github.io/Voice/ onto https://adamroden.github.io/Gazer/app/.
   Shared by the redirect pages, the kill-switch worker, and the node tests. */
(function (root) {
  "use strict";

  var GAZER_ORIGIN = "https://adamroden.github.io";
  var GAZER_APP = "/Gazer/app/";
  var VOICE_ROOT = "/Voice";
  var PIPER_CACHE = "aac-piper-models-v1";

  /* Files present in github.com/AdamRoden/Gazer gazer-web/ (master, import d5a4022).
     chess.html, grok.html, and js/piper.js are absent and fall back to the app root. */
  var GAZER_FILES = Object.create(null);
  [
    ".firebaserc",
    ".gitignore",
    "LICENSE.txt",
    "README.md",
    "THIRD-PARTY-NOTICES.md",
    "apple-touch-icon.png",
    "css/app.css",
    "data/NOTICE-word-class-10k.txt",
    "data/word-class-10k.json.gz",
    "eleven-callback/close.html",
    "eleven-callback/install.html",
    "eleven-callback/sw.js",
    "favicon.ico",
    "firebase.json",
    "firestore.rules",
    "icon-192.png",
    "icon-maskable.png",
    "icon.png",
    "index.html",
    "js/account-google.js",
    "js/account-sync.js",
    "js/account.js",
    "js/app.js",
    "js/audio-fx.js",
    "js/board-io.js",
    "js/color-picker.js",
    "js/compose.js",
    "js/eleven-handoff.js",
    "js/eleven-key.js",
    "js/eleven.js",
    "js/firebase-config.js",
    "js/history-ui.js",
    "js/hotkeys.js",
    "js/icon-studio.js",
    "js/keyboard.js",
    "js/osk.js",
    "js/output-device.js",
    "js/predict-data.js",
    "js/predict-type.js",
    "js/predict.js",
    "js/shell-ui.js",
    "js/speech-engines.js",
    "js/speech-playback.js",
    "js/starter-boards.js",
    "js/topics-edit.js",
    "js/topics.js",
    "js/vendor/lame.min.js",
    "js/voice-catalog-list.js",
    "js/voice-styles.js",
    "js/voice-tags.js",
    "js/voices.js",
    "js/workspace.js",
    "manifest.webmanifest",
    "sw.js",
    "tests/account-sync.test.js",
    "tests/eleven-handoff.test.js",
    "tests/eleven-tags.test.js",
    "tests/predict-eval.html",
    "tests/predict-type.html",
    "tests/predict.html",
    "tests/voice-model.test.js",
    "tests/voice-styles.test.js",
    "tests/voice-tags.test.js",
    "tools/build-word-class-10k.ps1",
    "tools/check-precache.js",
    "tools/eleven-callback-install.js"
  ].forEach(function (file) {
    GAZER_FILES[file] = true;
  });

  /* Every CACHE_NAME this app's sw.js has used, from the current file and git history.
     All of them match aac-workspace-* and therefore stay on disk (see shouldDeleteCache). */
  var VOICE_SHELL_CACHE_NAMES = [
    "aac-workspace-v1",
    "aac-workspace-v2",
    "aac-workspace-v3",
    "aac-workspace-v4",
    "aac-workspace-v25",
    "aac-workspace-v28",
    "aac-workspace-v33",
    "aac-workspace-v35",
    "aac-workspace-v36",
    "aac-workspace-v37",
    "aac-workspace-v38",
    "aac-workspace-v39",
    "aac-workspace-v42",
    "aac-workspace-v44",
    "aac-workspace-v48",
    "aac-workspace-v52",
    "aac-workspace-v53",
    "aac-workspace-v59",
    "aac-workspace-v60",
    "aac-workspace-v61",
    "aac-workspace-v64",
    "aac-workspace-v65",
    "aac-workspace-v68",
    "aac-workspace-v69",
    "aac-workspace-v70",
    "aac-workspace-v71",
    "aac-workspace-v72",
    "aac-workspace-v74",
    "aac-workspace-v76",
    "aac-workspace-v77",
    "aac-workspace-v80",
    "aac-workspace-v81",
    "aac-workspace-v82",
    "aac-workspace-v89",
    "aac-workspace-v90",
    "aac-workspace-v91",
    "aac-workspace-v92",
    "aac-workspace-v95",
    "aac-workspace-v97",
    "aac-workspace-v100",
    "aac-workspace-v101",
    "aac-workspace-v102",
    "aac-workspace-v103",
    "aac-workspace-v109",
    "aac-workspace-v111",
    "aac-workspace-v112",
    "aac-workspace-v114",
    "aac-workspace-v117",
    "aac-workspace-v118",
    "aac-workspace-v121"
  ];

  function isVoiceOwnedCache(name) {
    if (typeof name !== "string") return false;
    if (name === PIPER_CACHE) return true;
    for (var i = 0; i < VOICE_SHELL_CACHE_NAMES.length; i++) {
      if (VOICE_SHELL_CACHE_NAMES[i] === name) return true;
    }
    return false;
  }

  /* Delete only a Voice-owned cache that is outside the shared-origin families.
     aac-workspace-* is every historical shell name; gazer-web-* is Gazer.
     Both stay. The Piper model cache does not use those prefixes, so it is removed. */
  function shouldDeleteCache(name) {
    if (!isVoiceOwnedCache(name)) return false;
    if (name.indexOf("aac-workspace-") === 0) return false;
    if (name.indexOf("gazer-web-") === 0) return false;
    return true;
  }

  function splitHref(href) {
    var value = String(href);
    var hash = "";
    var hashAt = value.indexOf("#");
    if (hashAt !== -1) {
      hash = value.slice(hashAt);
      value = value.slice(0, hashAt);
    }
    var search = "";
    var queryAt = value.indexOf("?");
    if (queryAt !== -1) {
      search = value.slice(queryAt);
      value = value.slice(0, queryAt);
    }
    return { before: value, search: search, hash: hash };
  }

  function restFromPathname(pathname) {
    if (typeof pathname !== "string" || pathname === "") return null;
    if (pathname !== VOICE_ROOT && pathname.indexOf(VOICE_ROOT + "/") !== 0) return null;
    var rest = pathname === VOICE_ROOT ? "" : pathname.slice(VOICE_ROOT.length + 1);
    if (rest.indexOf("\\") !== -1 || rest.indexOf("?") !== -1 || rest.indexOf("#") !== -1) return null;
    try {
      rest = decodeURIComponent(rest);
    } catch (err) {
      return null;
    }
    if (rest === "") return "";
    var parts = rest.split("/");
    var kept = [];
    for (var i = 0; i < parts.length; i++) {
      if (parts[i] === "" || parts[i] === ".") continue;
      if (parts[i] === "..") return null;
      kept.push(parts[i]);
    }
    return kept.join("/");
  }

  function gazerPathForRest(rest) {
    if (rest == null) return GAZER_APP;
    if (rest === "") return GAZER_APP;
    if (GAZER_FILES[rest] === true) return GAZER_APP + rest;
    return GAZER_APP;
  }

  function mapVoiceUrl(href) {
    var parts = splitHref(href);
    var url = new URL(parts.before, GAZER_ORIGIN);
    var rest = restFromPathname(url.pathname);
    return GAZER_ORIGIN + gazerPathForRest(rest) + parts.search + parts.hash;
  }

  root.VoiceRedirect = {
    GAZER_ORIGIN: GAZER_ORIGIN,
    GAZER_APP: GAZER_APP,
    PIPER_CACHE: PIPER_CACHE,
    GAZER_FILES: GAZER_FILES,
    VOICE_SHELL_CACHE_NAMES: VOICE_SHELL_CACHE_NAMES,
    isVoiceOwnedCache: isVoiceOwnedCache,
    shouldDeleteCache: shouldDeleteCache,
    mapVoiceUrl: mapVoiceUrl
  };
})(typeof globalThis !== "undefined" ? globalThis : self);
