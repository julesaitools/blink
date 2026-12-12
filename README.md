# blink

**Move files and messages between devices using nothing but light.**

One device shows a fast-changing grid of QR codes; the other device points its camera at it
and the file materialises. No internet, Wi-Fi, Bluetooth, cable, account or server — every
byte is processed on the two devices.

* Works on a MacBook, iPhone, iPad, Android and any modern browser with a camera.
* Installs as an app (PWA) and then works **fully offline**.
* Receivers can **join at any moment**, look away and come back, miss or misread codes —
  the transfer simply continues.
* Every received file is **verified with SHA-256** to be byte-for-byte identical.
* Optional **Lock**: AES-256-GCM encryption with a random 12-character code.

---

## Run it on your MacBook and iPhone

The iPhone only allows camera access on pages served over **HTTPS**, so the app needs to be
opened from an HTTPS address once. After that it is cached on the device and works offline.

### Option A — GitHub Pages (recommended, 2 minutes, free)

1. On GitHub: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. Merge this branch into `main`. The *Deploy to GitHub Pages* workflow runs the tests, builds
   and publishes (it can also be re-run by hand from the Actions tab).
3. Open **`https://julesaitools.github.io/blink/`**
   * **MacBook (Safari or Chrome):** open the address. Optionally *File → Add to Dock* (Safari)
     or the install icon in Chrome's address bar.
   * **iPhone (Safari):** open the address, tap **Share → Add to Home Screen**. Launch blink
     from the home screen once while online so everything is cached.
4. Turn on Airplane Mode / disconnect Wi-Fi on both devices — blink keeps working.

### Option B — straight from your Mac on your local network

```bash
npm install
npm run serve:https          # builds and serves https://<your-mac>:4443 with a self-signed cert
```

* On the Mac open `https://localhost:4443` (accept the certificate warning).
* On the iPhone (same Wi-Fi) open `https://<your-mac-ip>:4443`, tap *Show Details → visit this
  website*. The camera works; offline installation does **not** (browsers refuse to install a
  service worker from a self-signed certificate) — use Option A for that.

### Option C — Mac only (for development)

```bash
npm install
npm run dev                  # http://localhost:5173 — camera works on localhost
```

## How to use

1. **Send:** choose a file (or drag/paste it) or type a message → *Start sending*. Turn the
   screen brightness up. Optionally switch on **Lock with a secret code**.
2. **Receive:** tap *Receive* on the other device and point the camera at the codes so they
   fill most of the frame (≈20–30 cm from a laptop screen). Progress, speed and time remaining
   appear as soon as the first code is caught.
3. If the receiver struggles, pick **Steady** on the sender. If the receiver reports
   *"Codes are visible but too small or blurry"*, move closer.
4. When done, the receiver shows the message or a preview with **Save / Share / Open / Copy**.

---

## What was tested — and how

Three kinds of evidence, clearly separated:

| Kind | What it is | Command |
|---|---|---|
| **Automated unit & protocol tests** | Fountain code, packet format, CRC, envelope, crypto, receiver state machine — 18 tests incl. text/100 KB/1 MB/5 MB transfers under loss, corruption, duplication, late join, interruption, transfer switching. | `npm test` |
| **Simulated optical channel (Node)** | Real QR codes → camera model (perspective, rotation, blur, noise, low contrast, rolling-shutter frame transitions) → the same zxing-cpp WASM decoder the app uses → receiver. | `npm test` (1 test: 40 KB file joined mid-stream, every 3rd capture torn by a frame transition), `npm run bench:channel` |
| **Browser end-to-end with a simulated camera** | Two Chromium pages run the production build: a laptop-sized **sender** and a phone-sized **receiver** whose camera is replaced by a canvas stream. The script films the sender's live canvas into the receiver with blur, rotation, keystone, hand-shake, reduced contrast and noise. Downloaded files are compared by SHA-256. All network requests are recorded. | `npm run build && npm run preview` then `npm run e2e` |
| **Physical devices** | **None.** I had no access to a camera, a MacBook or an iPhone in the build environment. Nothing in this README claims real-device results. | — |

### Acceptance scenarios (browser E2E, simulated camera, production build)

| Scenario | Result | Time | Effective speed |
|---|---|---|---|
| Short text message | ✅ identical | 0.14 s (2 frames) | — |
| 100 KB image (real JPEG) | ✅ SHA-256 identical | 3.8 s | 25.8 KB/s |
| 1 MB PDF (incompressible) | ✅ SHA-256 identical | 38.6 s | 25.9 KB/s |
| 5 MB binary, *Fast* preset, 1080p camera | ✅ SHA-256 identical | 128 s | 38.9 KB/s |
| Start receiving 6 s into the transmission | ✅ identical | 5.8 s | 25.7 KB/s |
| Camera pointed away for 5 s mid-transfer, then back | ✅ identical | 12.7 s (incl. 5 s away) | 15.8 KB/s overall |
| 50 % of camera frames lost | ✅ identical | 8.3 s | 18.0 KB/s |
| Locked (encrypted) transfer, code typed on receiver | ✅ identical | 3.2 s | 25.0 KB/s |
| Offline: service worker installed, network disabled, reload, transfer | ✅ identical | 2.4 s | 25.0 KB/s |
| No requests to any other origin during any scenario | ✅ 0 external requests | | |
| *Fast* preset with a 720p camera (expected to fail) | ✅ fails as predicted *and* the receiver shows "Move closer" guidance | | |

All 10 scenarios passed in a single run; raw results in `bench/results/e2e.json` and `bench/results/e2e.log`. (Speeds are for the default *Normal* preset unless stated;
the relay loop in headless Chromium captures ~13–27 frames/s, so these are a reasonable
stand-in for a 30 fps phone camera, but they are not a measurement of one.)

---

## Engineering decisions

**Platform: a Progressive Web App.** One codebase runs on macOS, iOS, Android, Windows and
Linux; it installs to the home screen and runs offline from a service worker cache. No App
Store, no Xcode. The trade-off: iOS Safari gives web apps a 30 fps camera stream and no manual
focus/exposure control — a native app could do somewhat better (see *Limitations*).

**Many small codes instead of one big code.** Research on animated-QR transfer
([RaptorQR](https://github.com/infrost/RaptorQR), [blastQR](https://codeberg.org/blast/blastqr),
[Decimen](https://betterstack.com/community/guides/tools/decimen-optical/)) and color barcodes
([libcimbar](https://github.com/sz3/libcimbar), ~106 KB/s) shows two levers: pixels per module
and robustness to partially captured frames. My own experiments confirmed both:

* `bench/channel.ts` (image-level simulation, zxing-cpp WASM): the camera needs roughly
  **3 pixels per QR module**. At 1080p a 2×2 grid of version-20 codes (3.4 KB per frame) decodes
  100 % in "handheld" conditions; a single version-40 code (2.9 KB) is similar on paper but…
* `bench/timing.ts` (display refresh vs. rolling-shutter camera): a single large code is torn by
  every display transition that crosses it, so it collapses above ~12 frames/s. A **2×2 grid
  keeps ~14 distinct frames/s at 15 fps**, because the rows of codes not crossed by the
  transition still decode. 3×3 helps further at 20+ fps (offered experimentally, see below).

The presets therefore are 2×2 grids: **Steady** (v12, 10 fps, ~14 KB/s raw), **Normal** (v16,
12 fps, ~30 KB/s raw, default on laptops), **Fast** (v20, 15 fps, ~50 KB/s raw, needs a good
1080p camera close to the screen). Phones default to Steady when *sending* (small screen).
Short messages use one small, easy code. QR byte mode with error-correction level L is used for
files: the fountain code, not QR's Reed–Solomon, handles lost frames.

**Rateless fountain code (own implementation, `src/core/fountain.ts`).** The payload is cut into
K blocks; each QR code carries one encoded symbol identified by a 32-bit seed. Any ~K distinct
symbols reconstruct the file regardless of which ones, in what order, or with what gaps — which
is exactly "join any time / look away / lose frames". Decisions validated by `bench/fountain-sim.ts`:

* Small payloads (K ≤ 256): systematic first pass + dense random combinations, decoded by
  Gaussian elimination → near-optimal (≤ 1–2 extra symbols).
* Larger payloads: **non-systematic LT code (robust soliton)** with peeling **plus a Gaussian
  elimination fallback over GF(2)** on the residual system. I first tried a systematic LT stream;
  it needed **30–50 % extra symbols** under 20 % loss because low-degree repair symbols mostly
  hit blocks the receiver already had. The final design needs **1–1.5 %** extra for K≤4 500 and
  **~6 %** for K≈8 400 (peeling alone: 7–13 %).
* The receiver can switch to a new transmission automatically (e.g. sender changed speed).

**Packets.** 18 bytes of header per code: magic/version, flags, random transfer id, payload
length, seed, CRC-32. A CRC failure or foreign QR code is simply ignored, so misreads can never
corrupt a file. A SHA-256 of the original is verified after reassembly.

**Decoding pipeline.** Camera frames (centre square, up to 1080×1080) go to a pool of 1–3
Web Workers running **zxing-cpp compiled to WebAssembly** (`zxing-wasm`, self-hosted, no CDN),
which reads all codes in a frame at once. Packets go to a separate worker running the fountain
decoder, so the final elimination step never freezes the camera preview.

**Compression and encryption.** Content is deflated (`fflate`) when that saves ≥5 %
(already-compressed files are detected with a cheap probe and skipped). Locking uses WebCrypto
only: PBKDF2-SHA-256 (600 000 iterations) → AES-256-GCM. Details: [`docs/SECURITY.md`](docs/SECURITY.md).

**Design.** Two primary actions, system font, one accent colour, light/dark mode, no settings
screen. The sender is a calm white card of codes with a soft glow; the receiver is a full-screen
camera with a viewfinder and a glass sheet showing a **mosaic** — each tile is 1/K of the file:
tiles fill softly as information arrives and turn solid as blocks are reconstructed — plus
percentage, speed and time remaining.

---

## Performance: how much bandwidth is realistic?

| Source | Numbers |
|---|---|
| Channel simulation, 1080p camera, "handheld" model (`bench/results/channel-1080p.txt`) | 2×2 v20: 3.4 KB per captured frame, 100 % decoded; 2×2 v25 (5.1 KB): 81 %; zxing decode ≈ 15–19 ms per 1080p frame on one x86 core |
| Timing model, 30 fps camera, decoder keeping up (`bench/results/timing.txt`) | 2×2 grid at 15 fps → ~14.4 distinct frames/s → **≈ 48 KB/s** for v20 |
| Browser E2E (simulated camera) | 25–26 KB/s at *Normal*, **39 KB/s at *Fast*** (5 MB in 128 s) |
| Published real-device results by others | Decimen laptop→phone tuned 20–25 KB/s; RaptorQR (4×v30, iPhone 16, lab) 180 KB/s; blastQR 1 code 25 fps ≈ 64 KB/s, 12 codes at 60 fps ≈ 1.7 MB/s on native apps |

**My honest expectation for MacBook → iPhone in Safari:** 15–40 KB/s handheld depending on
distance, steadiness, screen brightness and the iPhone's camera; i.e. 100 KB in ~5 s,
1 MB in ~40–70 s, 5 MB in ~2.5–6 min. This is an extrapolation from simulation, not a
measurement. The result screen shows the actual time and speed, so you can measure it.

**Lab mode for exploring the limit:** open `…/blink/?lab` on the *sender* to unlock two
untested denser presets (3×3 v14 at 20 fps, 2×2 v25 at 15 fps). In lab mode the receiver's result
screen also reports how many codes it needed.

### Practical limits found

* **Camera resolution / pixels per module** is the hard limit: at 720p only ≈1.5 KB/frame
  survives handheld conditions; the *Fast* preset needs a 1080p stream and a steady hand.
* **Display vs. camera refresh**: above ~15 fps (30 fps camera) frames are torn by rolling
  shutter; grids mitigate it, they don't remove it.
* **Decoder throughput on the phone**: needs ≈30 decoded frames/s to use a 30 fps camera fully.
  Measured only on desktop x86 (15–19 ms/frame); iPhone performance is unmeasured.
* **5 MB at *Normal* means K≈8 400 blocks**, above the elimination limit, so overhead rises to
  ~6 %; memory use is ~3× the file size during reception. Files up to ~20 MB are practical;
  the protocol caps payloads at 64 MB.

---

## Limitations & honest caveats

* **Not tested on physical devices.** Moiré, glare, autofocus hunting, exposure flicker,
  motion blur and real iPhone decode speed are not captured by the simulations. Expect to tune
  presets after real-world use (one table in `src/app/presets.ts`).
* iOS Safari/PWA quirks I could not verify: home-screen apps sometimes re-prompt for camera
  permission; *Save* in a home-screen app may open the share sheet instead of downloading
  (the *Share → Save to Files* path is the reliable one); the camera may pick a lens that cannot
  focus closer than ~20 cm.
* Phone → phone works with the same code, but small sender screens carry less data (Steady).
* One-way channel: the sender cannot know when the receiver is done; stop it with *Done*.
* Changing the speed on the sender starts a new transmission (the receiver follows automatically,
  but starts over).
* Security caveats are listed in [`docs/SECURITY.md`](docs/SECURITY.md) — most importantly,
  an unlocked transfer can be received by anyone who can see the screen.

---

## Project layout

```
src/core/       protocol: fountain code, packets, CRC, envelope (compression + crypto), transfer state machines
src/qr/         QR generation (byte mode), grid layout, Node zxing loader
src/sim/        camera/channel simulator used by tests and benchmarks
src/app/        UI (vanilla TypeScript + CSS), transmitter, camera scanner, presets
src/workers/    zxing-wasm decode worker, fountain receiver worker
tests/          vitest: core, transfer protocol, optical pipeline
e2e/            Playwright browser E2E with simulated camera
bench/          fountain overhead, channel (image-level), timing (refresh) benchmarks + results/
docs/           SECURITY.md
```

```bash
npm test                 # unit + protocol + optical simulation tests
npm run build            # type-check and production build into dist/
npm run e2e              # browser E2E (needs `npm run preview` running on :4173)
npm run bench:fountain   # fountain-code overhead
npm run bench:channel    # QR layout vs. camera conditions (args: w=1920 h=1080 trials=6)
npm run bench:timing     # display/camera refresh model
```

Dependencies: [`zxing-wasm`](https://github.com/Sec-ant/zxing-wasm) (QR decoding, Apache-2.0),
[`qrcode`](https://github.com/soldair/node-qrcode) (QR generation, MIT),
[`fflate`](https://github.com/101arrowz/fflate) (deflate, MIT). Everything else is in this repo.
