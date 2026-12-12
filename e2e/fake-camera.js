// Injected into the receiver page before the app loads. Replaces the real camera with a
// canvas stream onto which the test "films" the sender's screen, with camera-like
// degradation: rotation, keystone, blur, reduced contrast, sensor noise and a background.
(() => {
  const [W, H] = window.__fakeCamSize ?? [1280, 720];
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#333";
  ctx.fillRect(0, 0, W, H);
  const stream = c.captureStream(30);
  const noise = document.createElement("canvas");
  noise.width = 256;
  noise.height = 256;
  const nctx = noise.getContext("2d");
  const nd = nctx.createImageData(256, 256);
  for (let i = 0; i < nd.data.length; i += 4) {
    const v = Math.random() * 255;
    nd.data[i] = nd.data[i + 1] = nd.data[i + 2] = v;
    nd.data[i + 3] = 255;
  }
  nctx.putImageData(nd, 0, 0);
  navigator.mediaDevices.getUserMedia = async () => stream;
  // fill: fraction of the shorter side covered by the sender's codes; cy: vertical aim point
  // (the user centres the codes in the viewfinder, which sits at 38% of the screen height).
  const opts = { rot: 4, skew: 0.04, blur: 0.8, noise: 0.07, fill: 0.86, contrast: 0.8, cy: H > W ? 0.4 : 0.5 };
  let t = 0;
  async function feed(dataUrl) {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    t++;
    ctx.save();
    ctx.filter = "none";
    ctx.fillStyle = "#3a3a3a";
    ctx.fillRect(0, 0, W, H);
    ctx.translate(W / 2 + Math.sin(t / 7) * 8, H * opts.cy + Math.cos(t / 9) * 6); // hand shake
    ctx.rotate(((opts.rot + Math.sin(t / 11)) * Math.PI) / 180);
    ctx.transform(1, opts.skew, opts.skew / 2, 1, 0, 0);
    const s = (Math.min(W, H) * opts.fill) / img.height;
    ctx.filter = `blur(${opts.blur}px) contrast(${opts.contrast})`;
    ctx.drawImage(img, (-img.width * s) / 2, (-img.height * s) / 2, img.width * s, img.height * s);
    ctx.restore();
    ctx.save();
    ctx.globalAlpha = opts.noise;
    ctx.globalCompositeOperation = "overlay";
    const ox = Math.random() * 256, oy = Math.random() * 256;
    ctx.translate(-ox, -oy);
    ctx.fillStyle = ctx.createPattern(noise, "repeat");
    ctx.fillRect(0, 0, W + 256, H + 256);
    ctx.restore();
  }
  function away() {
    // Camera pointed at the room instead of the screen.
    ctx.filter = "none";
    ctx.fillStyle = `rgb(${60 + Math.random() * 20},${50 + Math.random() * 20},${40})`;
    ctx.fillRect(0, 0, W, H);
  }
  window.__fakeCam = { feed, away, opts };
})();
