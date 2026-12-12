// End-to-end acceptance tests in a real browser (Chromium via Playwright).
//
// Two pages run the production build: a SENDER (laptop-sized) and a RECEIVER (phone-sized).
// The receiver's camera is replaced by a canvas stream; this script repeatedly grabs the
// sender's live canvas and "films" it into the receiver with simulated camera degradation.
// The full app code path runs: animated QR rendering -> camera frames -> zxing-wasm workers
// -> fountain decoder worker -> envelope (decrypt/inflate/SHA-256) -> download.
// The relayed file is compared byte-for-byte (SHA-256) with the original.
//
// This is a SIMULATED optical channel, not a physical camera test.
import { createRequire } from "node:module";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const BASE = process.env.BLINK_URL ?? "http://localhost:4173/";
const only = process.argv.slice(2);
const fakeCam = readFileSync(new URL("./fake-camera.js", import.meta.url), "utf8");
const sha = (b) => createHash("sha256").update(b).digest("hex");
const results = [];

// Phone held in portrait: the camera stream is portrait too (as on a real iPhone).
async function setup(browser, { offline = false, cam = [720, 1280] } = {}) {
  const sctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const rctx = await browser.newContext({ ...devices["iPhone 13"], deviceScaleFactor: 1, acceptDownloads: true });
  await rctx.addInitScript(`window.__fakeCamSize = ${JSON.stringify(cam)};`);
  await rctx.addInitScript(fakeCam);
  const sender = await sctx.newPage();
  const receiver = await rctx.newPage();
  const external = [];
  for (const p of [sender, receiver]) {
    p.on("request", (r) => {
      const u = r.url();
      if (!u.startsWith(BASE) && !u.startsWith("blob:") && !u.startsWith("data:")) external.push(u);
    });
    p.on("pageerror", (e) => console.error("pageerror:", e.message));
  }
  await sender.goto(BASE);
  await receiver.goto(BASE);
  if (offline) {
    // Let the service worker install and take control, then cut the network and reload.
    for (const p of [sender, receiver]) {
      await p.evaluate(async () => {
        await navigator.serviceWorker.ready;
      });
      await p.reload();
      await p.evaluate(async () => navigator.serviceWorker.ready);
    }
    await sctx.setOffline(true);
    await rctx.setOffline(true);
    await sender.reload();
    await receiver.reload();
  }
  return { sctx, rctx, sender, receiver, external };
}

async function startSending(sender, file, { text, lock = false, speed } = {}) {
  await sender.click('[data-go="send"]');
  if (speed) await sender.evaluate((s) => localStorage.setItem("blink.speed", s), speed);
  if (text !== undefined) {
    await sender.click('[data-mode="text"]');
    await sender.fill("textarea", text);
  } else {
    await sender.setInputFiles("input[type=file]", file);
  }
  if (lock) await sender.click("[data-lock]", { force: true });
  await sender.click("[data-start]");
  await sender.waitForSelector(".sending canvas");
  return lock ? (await sender.textContent("[data-code]")).trim() : null;
}

/** Relay frames until the receiver shows a result (or timeout). */
async function relay(sender, receiver, { drop = 0, startAfterMs = 0, pause, timeoutMs = 600_000, onTick } = {}) {
  const t0 = Date.now();
  let relayed = 0, dropped = 0;
  await receiver.click('[data-go="receive"]');
  await receiver.waitForSelector(".receiving video");
  if (startAfterMs) await sender.waitForTimeout(startAfterMs);
  const tRx = Date.now();
  let firstProgressAt = 0;
  while (Date.now() - t0 < timeoutMs) {
    const elapsed = Date.now() - tRx;
    if (await receiver.$(".result, .error-card")) break;
    if (pause && elapsed > pause[0] && elapsed < pause[1]) {
      await receiver.evaluate(() => window.__fakeCam.away());
      await receiver.waitForTimeout(60);
      continue;
    }
    const url = await sender.evaluate(() => document.querySelector(".sending canvas").toDataURL("image/png"));
    if (Math.random() < drop) {
      dropped++;
      await receiver.evaluate(() => window.__fakeCam.away());
    } else {
      await receiver.evaluate((u) => window.__fakeCam.feed(u), url);
      relayed++;
    }
    if (!firstProgressAt && (await receiver.$('[data-sheet]:not(.away)'))) firstProgressAt = Date.now();
    if (onTick) await onTick(elapsed);
    if (!firstProgressAt && elapsed > 60_000) throw new Error("no codes decoded within 60 s");
  }
  return { seconds: (Date.now() - tRx) / 1000, relayed, dropped, firstProgressAt };
}

async function download(receiver) {
  const [dl] = await Promise.all([receiver.waitForEvent("download"), receiver.click("[data-save]")]);
  const path = await dl.path();
  return readFileSync(path);
}

async function scenario(name, fn) {
  if (only.length && !only.some((o) => name.toLowerCase().includes(o.toLowerCase()))) return;
  const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  const t0 = Date.now();
  try {
    const r = await fn(browser);
    results.push({ name, ok: true, ...r, wall: (Date.now() - t0) / 1000 });
    console.log(`PASS  ${name}`, JSON.stringify(r));
  } catch (e) {
    results.push({ name, ok: false, error: String(e) });
    console.log(`FAIL  ${name}: ${e.stack ?? e}`);
  } finally {
    await browser.close();
  }
}

async function fileScenario(browser, { name, mime, data, lock, speed, drop, startAfterMs, pause, offline, cam }) {
  const s = await setup(browser, { offline, cam });
  const code = await startSending(s.sender, { name, mimeType: mime, buffer: data }, { lock, speed });
  let typed = false;
  let shot = false;
  const shots = process.env.SHOTS;
  const r = await relay(s.sender, s.receiver, {
    drop,
    startAfterMs,
    pause,
    onTick: async (elapsed) => {
      if (shots && !shot && elapsed > 2500) {
        shot = true;
        await s.receiver.screenshot({ path: `${shots}/${name}-receiving.png` });
        await s.sender.screenshot({ path: `${shots}/${name}-sender.png` });
      }
      if (code && !typed && (await s.receiver.$("[data-codeinput]"))) {
        await s.receiver.fill("[data-codeinput]", code.toLowerCase().replace(/-/g, " "));
        typed = true;
      }
    },
  });
  if (!(await s.receiver.$(".result"))) throw new Error("receiver did not complete: " + (await s.receiver.textContent("body")).slice(0, 300));
  if (shots) await s.receiver.screenshot({ path: `${shots}/${name}-result.png` });
  const got = await download(s.receiver);
  const same = sha(got) === sha(data);
  if (!same) throw new Error(`HASH MISMATCH ${got.length} vs ${data.length}`);
  if (s.external.length) throw new Error("external requests: " + s.external.join(", "));
  return { bytes: data.length, identical: same, seconds: r.seconds, relayedFrames: r.relayed, droppedFrames: r.dropped, goodputKBps: +(data.length / r.seconds / 1000).toFixed(1), externalRequests: s.external.length };
}

await scenario("short text message", async (browser) => {
  const s = await setup(browser);
  const msg = "Meet at 7 — bring the blue notebook. 🚲";
  await startSending(s.sender, null, { text: msg });
  const r = await relay(s.sender, s.receiver, {});
  const got = (await s.receiver.textContent(".preview pre")).trim();
  if (got !== msg) throw new Error(`text mismatch: ${got}`);
  return { identical: true, seconds: r.seconds, relayedFrames: r.relayed };
});

await scenario("100 KB image", async (browser) => {
  // A real JPEG: render noisy gradient art in the browser and encode it.
  const p = await (await browser.newContext()).newPage();
  const jpeg = Buffer.from(
    await p.evaluate(async () => {
      const c = document.createElement("canvas");
      c.width = 640; c.height = 480;
      const x = c.getContext("2d");
      for (let i = 0; i < 4000; i++) { x.fillStyle = `hsl(${Math.random() * 360},70%,${30 + Math.random() * 50}%)`; x.fillRect(Math.random() * 640, Math.random() * 480, 12, 12); }
      let q = 0.9, b;
      do { b = await new Promise((r) => c.toBlob(r, "image/jpeg", q)); q -= 0.05; } while (b.size > 102400 && q > 0.2);
      return Array.from(new Uint8Array(await b.arrayBuffer()));
    }),
  );
  return fileScenario(browser, { name: "photo.jpg", mime: "image/jpeg", data: jpeg });
});

await scenario("1 MB PDF (incompressible content)", (browser) =>
  fileScenario(browser, { name: "report.pdf", mime: "application/pdf", data: Buffer.concat([Buffer.from("%PDF-1.7\n"), randomBytes(1_000_000 - 9)]) }),
);

await scenario("start receiving halfway", (browser) =>
  fileScenario(browser, { name: "half.bin", mime: "application/octet-stream", data: randomBytes(150_000), startAfterMs: 6000 }),
);

await scenario("interrupt and resume", (browser) =>
  fileScenario(browser, { name: "pause.bin", mime: "application/octet-stream", data: randomBytes(200_000), pause: [4000, 9000] }),
);

await scenario("50% simulated frame loss", (browser) =>
  fileScenario(browser, { name: "lossy.bin", mime: "application/octet-stream", data: randomBytes(150_000), drop: 0.5 }),
);

await scenario("encrypted transfer with secret code", (browser) =>
  fileScenario(browser, { name: "secret.pdf", mime: "application/pdf", data: randomBytes(80_000), lock: true }),
);

await scenario("offline (service worker, network disabled)", (browser) =>
  fileScenario(browser, { name: "offline.bin", mime: "application/octet-stream", data: randomBytes(60_000), offline: true }),
);

await scenario("5 MB binary (fast preset, 1080p camera)", (browser) =>
  fileScenario(browser, { name: "big.bin", mime: "application/octet-stream", data: randomBytes(5_000_000), speed: "fast", cam: [1080, 1920] }),
);

await scenario("fast preset with 720p camera: documented limit + guidance shown", async (browser) => {
  // Expected NOT to transfer (too few camera pixels per QR module, see bench/channel.ts).
  // What we verify is that the receiver explains what to do instead of silently hanging.
  const s = await setup(browser, { cam: [720, 1280] });
  await startSending(s.sender, { name: "x.bin", mimeType: "application/octet-stream", buffer: randomBytes(100_000) }, { speed: "fast" });
  let hint = "";
  await relay(s.sender, s.receiver, {
    timeoutMs: 20_000,
    onTick: async () => {
      hint = (await s.receiver.textContent("[data-chiptext]")) ?? "";
    },
  });
  if (await s.receiver.$(".result")) return { note: "unexpectedly succeeded" };
  if (!/Move closer/.test(hint)) throw new Error("no guidance shown, chip: " + hint);
  return { transferred: false, guidance: hint };
});

mkdirSync("bench/results", { recursive: true });
writeFileSync("bench/results/e2e.json", JSON.stringify({ date: new Date().toISOString(), results }, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} scenarios passed`);
process.exit(failed.length ? 1 : 0);
