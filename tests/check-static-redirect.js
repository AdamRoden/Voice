"use strict";

/* Serves this repo at /Voice/ the way GitHub Pages does, then checks the
   browser lands on the mapped Gazer URL. Run: node tests/check-static-redirect.js */

const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const root = path.join(__dirname, "..");
const HANDOFF = "?response_type=code&redirect_uri=http%3A%2F%2Flocalhost%3A8484%2Fcallback&key_handoff=clipboard&state=abc";
const CASES = [
  ["/Voice/", "https://adamroden.github.io/Gazer/app/"],
  ["/Voice/index.html?x=1#/settings", "https://adamroden.github.io/Gazer/app/index.html?x=1#/settings"],
  ["/Voice/#/voice", "https://adamroden.github.io/Gazer/app/#/voice"],
  ["/Voice/js/app.js?v=2#top", "https://adamroden.github.io/Gazer/app/js/app.js?v=2#top"],
  ["/Voice/css/app.css", "https://adamroden.github.io/Gazer/app/css/app.css"],
  ["/Voice/chess.html?keep=1#h", "https://adamroden.github.io/Gazer/app/?keep=1#h"],
  ["/Voice/grok.html" + HANDOFF + "#/settings", "https://adamroden.github.io/Gazer/app/" + HANDOFF + "#/settings"],
  ["/Voice/js/piper.js#/voice", "https://adamroden.github.io/Gazer/app/#/voice"],
  ["/Voice/eleven-callback/close.html" + HANDOFF + "#done", "https://adamroden.github.io/Gazer/app/eleven-callback/close.html" + HANDOFF + "#done"],
  ["/Voice/missing/page?q=1#z", "https://adamroden.github.io/Gazer/app/?q=1#z"]
];

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".ico": "image/x-icon"
};

function localFile(urlPath) {
  if (urlPath === "/Voice" || urlPath === "/Voice/" || urlPath === "/Voice/index.html") return "index.html";
  if (!urlPath.startsWith("/Voice/")) return null;
  const rel = urlPath.slice("/Voice/".length);
  if (rel === "" || rel.includes("..") || rel.includes("\\")) return null;
  const full = path.join(root, rel);
  if (!full.startsWith(root + path.sep) && full !== root) return null;
  if (fs.existsSync(full) && fs.statSync(full).isFile()) return rel;
  return null;
}

function startServer() {
  const server = http.createServer((req, res) => {
    const urlPath = new URL(req.url, "http://127.0.0.1").pathname;
    const rel = localFile(urlPath);
    const file = rel || "404.html";
    const body = fs.readFileSync(path.join(root, file));
    const ext = path.extname(file);
    res.writeHead(rel ? 200 : 404, {
      "Content-Type": TYPES[ext] || "application/octet-stream",
      "Cache-Control": "no-store"
    });
    res.end(body);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function startChrome(port) {
  const userData = fs.mkdtempSync("/tmp/voice-redirect-");
  const chrome = spawn("google-chrome", [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--remote-debugging-port=" + port,
    "--user-data-dir=" + userData,
    "about:blank"
  ], { stdio: "ignore" });
  return { chrome, userData };
}

async function waitForJson(port) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch("http://127.0.0.1:" + port + "/json/version");
      if (res.ok) return;
    } catch (err) {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Chrome debugging port did not open");
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const pending = new Map();
  const events = [];
  let seq = 0;
  const waitOpen = new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve);
    ws.addEventListener("error", () => reject(new Error("devtools socket failed")));
  });
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve } = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    } else if (msg.method) {
      events.forEach((fn) => fn(msg));
    }
  });
  return {
    ready: waitOpen,
    on(fn) { events.push(fn); },
    send(method, params) {
      const id = ++seq;
      ws.send(JSON.stringify({ id, method, params }));
      return new Promise((resolve) => pending.set(id, { resolve }));
    },
    close() { ws.close(); }
  };
}

function sameLanding(got, expected) {
  if (got === expected) return true;
  let actual;
  let want;
  try {
    actual = new URL(got);
    want = new URL(expected);
  } catch (err) {
    return false;
  }
  if (actual.origin !== want.origin || actual.pathname !== want.pathname || actual.search !== want.search) {
    return false;
  }
  if (actual.hash === want.hash) return true;
  // Gazer keeps a tab hash such as #/settings. Other hashes become the default tab after load.
  const appTabs = ["#/settings", "#/voice", "#/history", "#/topics", "#/board"];
  if (appTabs.indexOf(want.hash) !== -1) return false;
  return actual.hash === "#/topics";
}

async function finalHref(devPort, startUrl) {
  const created = await fetch("http://127.0.0.1:" + devPort + "/json/new?" + encodeURIComponent(startUrl), {
    method: "PUT"
  });
  if (!created.ok) throw new Error("json/new failed " + created.status);
  const tab = await created.json();
  const cdp = connect(tab.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  const deadline = Date.now() + 8000;
  let href = "";
  while (Date.now() < deadline) {
    const result = await cdp.send("Runtime.evaluate", {
      expression: "location.href",
      returnByValue: true
    });
    href = result.result && result.result.result && result.result.result.value || "";
    if (href.startsWith("https://adamroden.github.io/Gazer/")) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  cdp.close();
  await fetch("http://127.0.0.1:" + devPort + "/json/close/" + tab.id);
  return href;
}

async function main() {
  const server = await startServer();
  const sitePort = server.address().port;
  const devPort = 9333;
  const started = startChrome(devPort);
  const chrome = started.chrome;
  let failed = 0;
  try {
    await waitForJson(devPort);
    for (const [reqPath, expected] of CASES) {
      const start = "http://127.0.0.1:" + sitePort + reqPath;
      const href = await finalHref(devPort, start);
      if (!sameLanding(href, expected)) {
        failed += 1;
        console.error("FAIL " + reqPath);
        console.error("  got  " + href);
        console.error("  want " + expected);
      } else {
        console.log("ok  " + reqPath);
      }
    }
  } finally {
    chrome.kill("SIGKILL");
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => setTimeout(resolve, 50));
    try { fs.rmSync(started.userData, { recursive: true, force: true }); } catch (err) {}
  }
  if (failed) {
    console.error(failed + " failed");
    process.exit(1);
  }
  console.log("static redirect check passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
