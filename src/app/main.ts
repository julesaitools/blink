import "./styles.css";
import { icons } from "./icons";
import { aboutDuration, formatBytes, formatDuration, formatRate } from "./format";
import { labMode, planFor, presetById, presetsOffered, type SpeedId } from "./presets";
import { Transmitter } from "./sender-engine";
import { Scanner } from "./scanner";
import { openEnvelope, sealEnvelope, WrongCodeError, type Item, type Manifest } from "../core/envelope";
import { formatSecretCode, generateSecretCode, isCompleteSecretCode } from "../core/secretcode";
import type { ReceiverOut } from "../workers/receiver.worker";
import type { ReceiverStatus } from "../core/transfer";

const app = document.getElementById("app")!;
let cleanup: (() => void) | null = null;

function mount(html: string, cls: string): HTMLElement {
  cleanup?.();
  cleanup = null;
  app.innerHTML = `<section class="screen ${cls}">${html}</section>`;
  window.scrollTo(0, 0);
  return app.firstElementChild as HTMLElement;
}
const $ = <T extends HTMLElement = HTMLElement>(root: ParentNode, sel: string) => root.querySelector(sel) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function toast(msg: string) {
  const t = document.createElement("div");
  t.className = "toast";
  t.setAttribute("role", "status");
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2200);
}

async function keepAwake(): Promise<() => void> {
  try {
    const lock = await (navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<{ release(): Promise<void> }> } }).wakeLock?.request("screen");
    return () => void lock?.release().catch(() => {});
  } catch {
    return () => {};
  }
}

const bar = (title = "") => `<div class="bar"><button class="back" data-back>${icons.back}Back</button><span class="bar-title">${title}</span><span style="width:60px"></span></div>`;
function wireBack(root: HTMLElement, to: () => void = home) {
  root.querySelectorAll("[data-back]").forEach((b) => b.addEventListener("click", to));
}

// ---------------------------------------------------------------- home
function home() {
  const root = mount(
    `<div class="col">
      <div class="brand">${icons.mark}<div class="wordmark">blink</div>
        <p class="tagline">Move files and messages between devices using nothing but light.</p></div>
      <div class="actions">
        <button class="action" data-go="send"><span class="icon">${icons.send}</span>
          <span><div class="t">Send</div><div class="d">Show a file or message on this screen</div></span>${icons.chevron.replace("<svg", '<svg class="chev"')}</button>
        <button class="action secondary" data-go="receive"><span class="icon">${icons.receive}</span>
          <span><div class="t">Receive</div><div class="d">Catch it with this device's camera</div></span>${icons.chevron.replace("<svg", '<svg class="chev"')}</button>
      </div>
      <div class="foot">
        <span class="pill">${icons.wifiOff}Works offline · nothing leaves your devices</span>
        <button class="link" data-go="info">How it works &amp; privacy</button>
      </div>
    </div>`,
    "home",
  );
  root.querySelector('[data-go="send"]')!.addEventListener("click", () => compose());
  root.querySelector('[data-go="receive"]')!.addEventListener("click", () => receiving());
  root.querySelector('[data-go="info"]')!.addEventListener("click", info);
}

// ---------------------------------------------------------------- compose
function defaultSpeed(): SpeedId {
  const saved = localStorage.getItem("blink.speed") as SpeedId | null;
  if (saved && presetsOffered().some((p) => p.id === saved)) return saved;
  return Math.min(screen.width, screen.height) < 500 ? "steady" : "normal";
}

function compose(initial?: Item) {
  let mode: "file" | "text" = initial?.kind === "text" ? "text" : "file";
  let item: Item | null = initial ?? null;
  let lock = false;
  const root = mount(
    `${bar("Send")}<div class="col">
      <div class="seg" role="group" aria-label="What to send">
        <button data-mode="file">File</button><button data-mode="text">Message</button></div>
      <div data-slot></div>
      <label class="row">${icons.lock}<span class="lbl">Lock with a secret code<div class="s">The receiver types a code to open it</div></span>
        <span class="switch"><input type="checkbox" data-lock aria-label="Lock with a secret code"></span></label>
      <p class="muted small center" data-est></p>
      <button class="btn primary block" data-start disabled>${icons.send}Start sending</button>
    </div>`,
    "compose",
  );
  wireBack(root);
  const slot = $(root, "[data-slot]");
  const start = $<HTMLButtonElement>(root, "[data-start]");
  const est = $(root, "[data-est]");

  const updateEstimate = () => {
    start.disabled = !item || item.data.length === 0;
    if (!item || !item.data.length) return void (est.textContent = "");
    const p = planFor(item.data.length + 120, presetById(defaultSpeed()));
    const s = (item.data.length * 1.05) / p.rawRate;
    est.textContent = item.data.length > 20e6 ? `Large file: this will take ${aboutDuration(s)}. Files under 5 MB work best.` : `Takes ${aboutDuration(s)} to receive.`;
  };

  const render = () => {
    root.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === mode)));
    if (mode === "text") {
      const text = item?.kind === "text" ? new TextDecoder().decode(item.data) : "";
      slot.innerHTML = `<textarea class="message" placeholder="Type a message…" aria-label="Message">${esc(text)}</textarea>`;
      const ta = $<HTMLTextAreaElement>(slot, "textarea");
      const sync = () => {
        item = ta.value ? { name: "Message", type: "text/plain;charset=utf-8", kind: "text", data: new TextEncoder().encode(ta.value) } : null;
        updateEstimate();
      };
      ta.addEventListener("input", sync);
      sync();
      setTimeout(() => ta.focus(), 50);
    } else if (item && item.kind === "file") {
      const isImg = item.type.startsWith("image/");
      const url = isImg ? URL.createObjectURL(new Blob([item.data as BlobPart], { type: item.type })) : "";
      slot.innerHTML = `<div class="file-chip"><span class="fi">${isImg ? `<img src="${url}" alt="">` : icons.file}</span>
        <span class="meta"><div class="nm">${esc(item.name)}</div><div class="muted small">${formatBytes(item.data.length)}</div></span>
        <button class="icon-btn" data-clear aria-label="Remove file">${icons.close}</button></div>`;
      $(slot, "[data-clear]").addEventListener("click", () => {
        item = null;
        render();
      });
      updateEstimate();
    } else {
      item = null;
      slot.innerHTML = `<label class="drop">${icons.upload}<span class="t">Choose a file</span>
        <span class="muted small">Photos, PDFs, documents — anything up to a few megabytes</span>
        <input type="file" aria-label="Choose a file"></label>`;
      const drop = $(slot, ".drop");
      const input = $<HTMLInputElement>(slot, "input");
      input.addEventListener("change", () => input.files?.[0] && takeFile(input.files[0]));
      drop.addEventListener("dragover", (e) => (e.preventDefault(), drop.classList.add("over")));
      drop.addEventListener("dragleave", () => drop.classList.remove("over"));
      drop.addEventListener("drop", (e) => {
        e.preventDefault();
        drop.classList.remove("over");
        const f = e.dataTransfer?.files?.[0];
        if (f) takeFile(f);
      });
      updateEstimate();
    }
  };
  const takeFile = async (f: File) => {
    item = { name: f.name || "file", type: f.type || "application/octet-stream", kind: "file", data: new Uint8Array(await f.arrayBuffer()) };
    mode = "file";
    render();
  };
  root.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((b) =>
    b.addEventListener("click", () => {
      if (mode === b.dataset.mode) return;
      mode = b.dataset.mode as "file" | "text";
      item = null;
      render();
    }),
  );
  $<HTMLInputElement>(root, "[data-lock]").addEventListener("change", (e) => (lock = (e.target as HTMLInputElement).checked));
  const onPaste = (e: ClipboardEvent) => {
    const f = e.clipboardData?.files?.[0];
    if (f) takeFile(f);
  };
  document.addEventListener("paste", onPaste);
  cleanup = () => document.removeEventListener("paste", onPaste);
  start.addEventListener("click", async () => {
    if (!item) return;
    start.disabled = true;
    start.textContent = "Preparing…";
    const code = lock ? generateSecretCode() : undefined;
    const env = await sealEnvelope(item, code);
    sending(item, env, code);
  });
  render();
}

// ---------------------------------------------------------------- sending
function sending(item: Item, envelope: Uint8Array, code?: string) {
  let speed = defaultSpeed();
  const root = mount(
    `<div class="stage"><canvas aria-label="Animated codes carrying your ${item.kind === "text" ? "message" : "file"}"></canvas></div>
     <div class="panel">
       <div class="live"><span class="dot"></span><span data-live>Sending</span></div>
       <div class="headline">${esc(item.kind === "text" ? "Message" : item.name)}</div>
       <div class="muted small" data-sub></div>
       ${
         code
           ? `<button class="code-box" data-reveal aria-label="Show secret code">${icons.lock}<span style="text-align:left"><div class="code hidden" data-code>${code}</div>
              <div class="muted small" data-codehint>Tap to show the code. Tell it to the receiver privately.</div></span></button>`
           : ""
       }
       <div data-speedwrap><div class="muted small" style="margin-bottom:6px">If the other device has trouble, choose Steady.</div>
         <div class="seg" role="group" aria-label="Speed">${presetsOffered()
           .map((p) => `<button data-speed="${p.id}">${p.label}</button>`)
           .join("")}</div></div>
       <button class="btn block" data-stop>Done</button>
     </div>`,
    "sending",
  );
  const canvas = $<HTMLCanvasElement>(root, "canvas");
  const stage = $(root, ".stage");
  let tx: Transmitter;
  let release = () => {};
  keepAwake().then((r) => (release = r));

  const size = () => {
    const r = stage.getBoundingClientRect();
    const pad = 40; // room for the glow
    const side = Math.max(160, Math.min(r.width - pad, r.height - pad));
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(side * dpr);
    canvas.height = Math.round(side * dpr);
    canvas.style.width = `${side}px`;
    canvas.style.height = `${side}px`;
    tx?.draw(Math.max(0, tx.framesShown));
  };
  const begin = () => {
    tx?.stop();
    tx = new Transmitter(canvas, envelope, !!code, presetById(speed), { name: item.name, type: item.type, kind: item.kind });
    root.querySelectorAll<HTMLButtonElement>("[data-speed]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.speed === speed)));
    $(root, "[data-speedwrap]").style.display = tx.plan.grid === 1 ? "none" : "";
    $(root, "[data-sub]").textContent = `${formatBytes(item.data.length)} · receiving takes ${aboutDuration(tx.expectedSeconds)}`;
    $(root, "[data-live]").textContent = `Sending · ${formatRate(tx.plan.rawRate)}`;
    tx.start();
  };
  root.querySelectorAll<HTMLButtonElement>("[data-speed]").forEach((b) =>
    b.addEventListener("click", () => {
      if (speed === b.dataset.speed) return;
      speed = b.dataset.speed as SpeedId;
      localStorage.setItem("blink.speed", speed);
      begin();
      toast("Speed changed — the receiver starts over");
    }),
  );
  root.querySelector("[data-reveal]")?.addEventListener("click", () => {
    $(root, "[data-code]").classList.toggle("hidden");
  });
  const ro = new ResizeObserver(size);
  ro.observe(stage);
  begin();
  size();
  $(root, "[data-stop]").addEventListener("click", () => compose(item));
  cleanup = () => {
    tx.stop();
    ro.disconnect();
    release();
  };
}

// ---------------------------------------------------------------- receiving
function receiving() {
  const root = mount(
    `<video playsinline muted autoplay></video><div class="shade"></div>
     <div class="finder"><i></i><i></i><i></i><i></i></div>
     <div class="topbar"><span class="chip glass" data-chip><span class="dot" style="background:#fff"></span><span data-chiptext>Starting camera…</span></span>
       <button class="close glass" data-close aria-label="Close">${icons.close}</button></div>
     <div class="sheet glass away" data-sheet>
       <div class="sheet-head"><div class="meta"><div class="nm" data-name>Incoming</div><div class="s" data-size></div></div><div class="pct" data-pct>0%</div></div>
       <canvas class="mosaic" data-mosaic aria-hidden="true"></canvas>
       <div class="stats"><div><b data-speed>—</b><span>Speed</span></div><div><b data-eta>—</b><span>Remaining</span></div><div><b data-codes>0</b><span>Codes</span></div></div>
       <div class="hint" data-hint hidden></div>
       <div data-lockslot></div>
     </div>`,
    "receiving",
  );
  const video = $<HTMLVideoElement>(root, "video");
  const sheet = $(root, "[data-sheet]");
  const chipText = $(root, "[data-chiptext]");
  const hint = $(root, "[data-hint]");
  const finder = $(root, ".finder");
  const mosaic = $<HTMLCanvasElement>(root, "[data-mosaic]");
  const worker = new Worker(new URL("../workers/receiver.worker.ts", import.meta.url), { type: "module" });
  let secret = "";
  let status: ReceiverStatus | null = null;
  let envelope: Uint8Array | null = null;
  let finished = false;
  let release = () => {};
  const history: { t: number; c: number }[] = [];
  const order: number[] = [];
  let firstAt = 0;
  let doneAt = 0;

  const scanner = new Scanner(video, (codes) => worker.postMessage({ type: "packets", list: codes }, codes.map((c) => c.buffer)));
  // Decode the part of the video under the viewfinder (plus a margin), accounting for the
  // object-fit: cover scaling of the preview.
  scanner.crop = (vw, vh) => {
    const v = video.getBoundingClientRect();
    const f = finder.getBoundingClientRect();
    const scale = Math.max(v.width / vw, v.height / vh);
    const offX = v.left + (v.width - vw * scale) / 2;
    const offY = v.top + (v.height - vh * scale) / 2;
    const cx = (f.left + f.width / 2 - offX) / scale;
    const cy = (f.top + f.height / 2 - offY) / scale;
    const side = Math.min(vw, vh, (f.width * 1.2) / scale);
    return { side, sx: Math.min(Math.max(0, cx - side / 2), vw - side), sy: Math.min(Math.max(0, cy - side / 2), vh - side) };
  };
  const stopAll = () => {
    scanner.stop();
    worker.terminate();
    clearInterval(timer);
    release();
  };
  cleanup = stopAll;
  $(root, "[data-close]").addEventListener("click", home);

  scanner
    .start()
    .then(() => {
      chipText.textContent = "Point at the sending screen";
      keepAwake().then((r) => (release = r));
    })
    .catch((err: Error) => {
      stopAll();
      cameraError(err);
    });

  const lockUi = () => {
    const slot = $(root, "[data-lockslot]");
    if (!status?.encrypted || slot.childElementCount) return;
    slot.innerHTML = `<div class="dark-panel"><div class="small" style="margin-bottom:8px;display:flex;gap:6px;align-items:center">${icons.lock.replace("<svg", '<svg width="16" height="16"')}Locked. Enter the code shown on the sender.</div>
      <div class="code-input"><input data-codeinput inputmode="text" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX" maxlength="14" aria-label="Secret code"></div></div>`;
    const input = $<HTMLInputElement>(slot, "input");
    input.addEventListener("input", () => {
      const f = formatSecretCode(input.value);
      if (f !== input.value) input.value = f;
      secret = isCompleteSecretCode(f) ? f : "";
      if (secret && envelope) finish();
    });
  };

  const drawMosaic = (known: Uint8Array | null) => {
    if (!status) return;
    const dpr = window.devicePixelRatio || 1;
    const W = Math.round(mosaic.clientWidth * dpr);
    const H = Math.round(mosaic.clientHeight * dpr);
    if (mosaic.width !== W) mosaic.width = W;
    if (mosaic.height !== H) mosaic.height = H;
    const ctx = mosaic.getContext("2d")!;
    ctx.clearRect(0, 0, W, H);
    const K = status.K;
    // Tiles in a grid matching the canvas aspect ratio. Each tile is 1/K of the file:
    // soft = information collected, bright = block already reconstructed.
    const cols = Math.max(1, Math.round(Math.sqrt((K * W) / H)));
    const rows = Math.ceil(K / cols);
    const tw = W / cols;
    const th = H / rows;
    if (order.length !== K) {
      order.length = 0;
      for (let i = 0; i < K; i++) order.push(i);
      for (let i = K - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
    }
    const gap = tw > 6 && th > 6 ? Math.max(1, dpr) : 0;
    ctx.fillStyle = "rgba(255,255,255,0.08)";
    ctx.fillRect(0, 0, W, H);
    const lit = new Uint8Array(K);
    for (let i = 0; i < Math.min(K, status.collected); i++) lit[order[i]] = 1;
    for (let i = 0; i < K; i++) {
      const on = known?.[i] || status.done;
      if (!on && !lit[i]) continue;
      ctx.fillStyle = on ? "#a5a5ff" : "rgba(165,165,255,0.38)";
      ctx.fillRect((i % cols) * tw, Math.floor(i / cols) * th, tw - gap, th - gap);
    }
  };

  worker.onmessage = (e: MessageEvent<ReceiverOut>) => {
    const m = e.data;
    if (m.type === "status" && m.status) {
      if (m.switched) {
        history.length = 0;
        firstAt = 0;
        toast("New transmission — starting over");
      }
      status = m.status;
      update(m.known);
    }
    if (m.type === "done") {
      status = m.status;
      envelope = m.envelope;
      update(null);
      finish();
    }
  };

  const update = (known: Uint8Array | null) => {
    if (!status) return;
    if (!firstAt) firstAt = performance.now();
    if (status.done && !doneAt) doneAt = performance.now();
    sheet.classList.remove("away");
    finder.classList.add("locked");
    const ann = status.announcement;
    $(root, "[data-name]").textContent = status.encrypted ? "Locked file" : ann ? (ann.kind === "text" ? "Message" : ann.name) : "Incoming";
    $(root, "[data-size]").textContent = `${status.encrypted ? "About " : ""}${formatBytes(status.payloadLength)}`;
    const now = performance.now();
    history.push({ t: now, c: status.collected });
    while (history.length > 2 && now - history[0].t > 4000) history.shift();
    const frac = status.done ? 1 : Math.min(0.99, status.collected / (status.K * 1.02));
    $(root, "[data-pct]").textContent = `${Math.floor(frac * 100)}%`;
    $(root, "[data-codes]").textContent = String(status.receivedSymbols);
    const h0 = history[0];
    const dt = (now - h0.t) / 1000;
    if (dt > 0.8) {
      const blocksPerSec = (status.collected - h0.c) / dt;
      const rate = blocksPerSec * status.blockSize;
      $(root, "[data-speed]").textContent = formatRate(rate);
      const left = Math.max(0, status.K * 1.02 - status.collected);
      $(root, "[data-eta]").textContent = blocksPerSec > 0.05 ? formatDuration(left / blocksPerSec) : "—";
    }
    chipText.textContent = status.done ? "Received" : "Receiving";
    lockUi();
    drawMosaic(known);
  };

  // Guidance when the signal drops out.
  const timer = setInterval(() => {
    if (finished || envelope) return;
    const now = performance.now();
    const since = now - (scanner.stats.lastCodeAt || 0);
    const blurry = now - scanner.stats.lastUnreadableAt < 1000 && since > 2000;
    if (blurry) {
      hint.hidden = !status;
      hint.textContent = "Codes are visible but too small or blurry. Move closer, or choose Steady on the sender.";
      chipText.textContent = status ? "Paused" : "Move closer";
    } else if (status && since > 1500) {
      hint.hidden = false;
      hint.textContent = "Point back at the sending screen — nothing is lost.";
      chipText.textContent = "Paused";
      finder.classList.remove("locked");
    } else if (status) {
      hint.hidden = true;
    } else if (scanner.stats.framesDecoded > 90) {
      chipText.textContent = "Fill the frame with the codes";
    }
  }, 500);

  const finish = async () => {
    if (!envelope || finished) return;
    if (status?.encrypted && !secret) {
      lockUi();
      hint.hidden = false;
      hint.textContent = "Received. Enter the code to open it.";
      chipText.textContent = "Received";
      scanner.stop();
      return;
    }
    try {
      const out = await openEnvelope(envelope, secret || undefined);
      finished = true;
      stopAll();
      result(out.manifest, out.data, { seconds: ((doneAt || performance.now()) - firstAt) / 1000, codes: status?.receivedSymbols ?? 0, K: status?.K ?? 0 });
    } catch (err) {
      if (err instanceof WrongCodeError) {
        scanner.stop();
        const input = root.querySelector<HTMLInputElement>("[data-codeinput]");
        hint.hidden = false;
        hint.textContent = "That code doesn't match. Check it and try again.";
        input?.classList.remove("shake");
        void input?.offsetWidth;
        input?.classList.add("shake");
        input?.select();
        secret = "";
      } else {
        finished = true;
        stopAll();
        failure("The file arrived damaged and was rejected. Please try again.");
      }
    }
  };
}

function cameraError(err: Error) {
  const denied = err.name === "NotAllowedError" || err.name === "SecurityError";
  const root = mount(
    `${bar()}<div class="col"><div class="error-card"><h2 style="margin:0 0 8px">${denied ? "Camera access needed" : "Camera unavailable"}</h2>
      <p class="muted" style="margin:0">${
        denied
          ? "blink uses the camera only to read the codes on the other screen. Nothing is recorded or sent anywhere. Allow camera access in your browser settings, then try again."
          : !window.isSecureContext
            ? "The camera only works when blink is opened over a secure (https) connection or from this computer (localhost)."
            : "No camera could be started on this device."
      }</p></div>
      <button class="btn primary block" data-retry>Try again</button></div>`,
    "",
  );
  wireBack(root);
  $(root, "[data-retry]").addEventListener("click", () => receiving());
}

function failure(msg: string) {
  const root = mount(`${bar()}<div class="col"><div class="error-card"><p style="margin:0">${esc(msg)}</p></div><button class="btn primary block" data-retry>Receive again</button></div>`, "");
  wireBack(root);
  $(root, "[data-retry]").addEventListener("click", () => receiving());
}

// ---------------------------------------------------------------- result
function result(manifest: Manifest, data: Uint8Array, stats?: { seconds: number; codes: number; K: number }) {
  const blob = new Blob([data as BlobPart], { type: manifest.type });
  const url = URL.createObjectURL(blob);
  const isText = manifest.kind === "text" || (manifest.type.startsWith("text/") && data.length < 200_000);
  const isImage = manifest.type.startsWith("image/");
  const text = isText ? new TextDecoder().decode(data) : "";
  const file = new File([blob], manifest.name, { type: manifest.type });
  const canShare = !!navigator.canShare?.({ files: [file] });
  const root = mount(
    `<div class="col">
      <div class="done-badge"><div class="check">${icons.check}</div>
        <h1 class="title">${manifest.kind === "text" ? "Message received" : "File received"}</h1>
        ${manifest.kind === "text" ? "" : `<div class="muted center" style="word-break:break-word">${esc(manifest.name)} · ${formatBytes(data.length)}</div>`}
      </div>
      ${isImage ? `<div class="preview"><img src="${url}" alt="${esc(manifest.name)}"></div>` : isText ? `<div class="preview"><pre>${esc(text)}</pre></div>` : `<div class="file-chip"><span class="fi">${icons.file}</span><span class="meta"><div class="nm">${esc(manifest.name)}</div><div class="muted small">${esc(manifest.type)}</div></span></div>`}
      <div class="verified">${icons.checkSmall}Identical to the original (SHA-256 verified)</div>
      ${stats && stats.seconds > 0.5 ? `<div class="muted small center">${formatDuration(stats.seconds)} · ${formatRate(data.length / stats.seconds)}${labMode ? ` · ${stats.codes} codes for ${stats.K} blocks` : ""}</div>` : ""}
      <div class="btn-row">
        ${isText ? `<button class="btn primary" data-copy>${icons.copy}Copy</button>` : ""}
        ${canShare ? `<button class="btn ${isText ? "" : "primary"}" data-share>${icons.share}Share</button>` : ""}
        ${manifest.kind === "file" ? `<a class="btn ${canShare ? "" : "primary"}" data-save href="${url}" download="${esc(manifest.name)}">${icons.save}Save</a>` : ""}
      </div>
      ${manifest.kind === "file" && !isImage && !isText ? `<a class="btn block" href="${url}" target="_blank" rel="noopener">${icons.open}Open</a>` : ""}
      <button class="btn block" data-again>Receive another</button>
      <button class="link" data-home>Done</button>
    </div>`,
    "result",
  );
  root.querySelector("[data-copy]")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast("Copied");
    } catch {
      toast("Couldn't copy — select the text instead");
    }
  });
  root.querySelector("[data-share]")?.addEventListener("click", () => navigator.share({ files: [file] }).catch(() => {}));
  $(root, "[data-again]").addEventListener("click", () => receiving());
  $(root, "[data-home]").addEventListener("click", home);
  cleanup = () => setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// ---------------------------------------------------------------- info
function info() {
  const root = mount(
    `${bar("About")}<div class="col info">
      <h2>How it works</h2>
      <p>The sending screen shows a fast-changing grid of QR codes. Each code carries a small, self-contained piece of a mathematically mixed version of your file (a “fountain code”). The receiving camera can start at any moment, miss codes, or look away for a while — any large enough collection of codes rebuilds the file, which is then checked with SHA-256 so it is byte-for-byte identical to the original.</p>
      <h2>Privacy</h2>
      <ul>
        <li><b>Your files never go online.</b> Transfers happen only through the screen and camera. There are no accounts, servers, analytics or trackers. When you are online, blink only checks its own website for app updates.</li>
        <li><b>Your camera stays on the device.</b> Camera frames are decoded locally and never stored.</li>
      </ul>
      <h2>What a lock protects — and what it doesn't</h2>
      <ul>
        <li>Without a lock, <b>anyone who can see or film the sending screen can receive the file</b>, just like someone reading over your shoulder.</li>
        <li>With a lock, the file is encrypted with AES-256-GCM using a key derived (PBKDF2-SHA-256, 600 000 rounds) from a random 12-character code. Someone who films the codes but doesn't know the code cannot read the file, its name or its type.</li>
        <li>The lock is only as private as the code: anyone who sees the code <i>and</i> the codes on screen can open the file. Share the code by voice or another private channel, not on the same screen in view of others.</li>
        <li>The approximate size of the file and the fact that a transfer happened are always visible.</li>
        <li>blink cannot detect someone filming the screen. Encryption runs inside your browser; it protects data in transit over light, not a device that is already compromised.</li>
      </ul>
      <h2>Tips</h2>
      <ul><li>Turn the sending screen's brightness up and avoid reflections.</li><li>Hold the receiving camera so the codes fill most of the frame.</li><li>If it struggles, choose <b>Steady</b> on the sender.</li></ul>
      <p class="small">blink · version ${__APP_VERSION__}</p>
    </div>`,
    "",
  );
  wireBack(root);
}

declare const __APP_VERSION__: string;

home();
