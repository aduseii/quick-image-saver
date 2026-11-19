/*
 * Quick Image Saver — puts a picture (Instagram's story header: profile
 * picture, username, time) on every frame of a video, inside the browser.
 *
 * The picture has to become part of each frame, so the video is decoded,
 * drawn with the header on top, and encoded again as H.264 (WebCodecs) at a
 * high bitrate. The sound is not touched: it is copied byte for byte.
 *
 *   QISBurn.burn({ video, audio, overlay, onProgress }) -> { blob, w, h, seconds }
 *     video / audio: tracks from QISMux.parseTrack / QISMux.parseFile
 *     overlay(W, H): returns a canvas (or ImageBitmap) the size of the video
 */
(function (root) {
  'use strict';
  const M = root.QISMux;

  const fourcc = (u8, p) => String.fromCharCode(u8[p], u8[p + 1], u8[p + 2], u8[p + 3]);
  const hex2 = (n) => n.toString(16).toUpperCase().padStart(2, '0');
  const dec2 = (n) => String(n).padStart(2, '0');

  // Child boxes of a sample entry (avcC, vpcC, ...). Visual entries have 78 bytes of fields first.
  function entryOf(track) {
    const u8 = track.stsd;
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const start = 16; // stsd header (8) + version/flags (4) + entry count (4)
    const size = dv.getUint32(start);
    const type = fourcc(u8, start + 4);
    const kids = {};
    let p = start + 8 + 78;
    while (p + 8 <= start + size) {
      const len = dv.getUint32(p);
      if (len < 8 || p + len > start + size) break;
      kids[fourcc(u8, p + 4)] = u8.subarray(p + 8, p + len);
      p += len;
    }
    return { type, kids, w: dv.getUint16(start + 8 + 24), h: dv.getUint16(start + 8 + 26) };
  }

  function reverseBits32(v) {
    let r = 0;
    for (let i = 0; i < 32; i++) { r = (r << 1) | (v & 1); v >>>= 1; }
    return r >>> 0;
  }

  // The WebCodecs name for the source video's format, and its setup bytes.
  function decoderConfig(track) {
    const e = entryOf(track);
    const k = e.kids;
    if ((e.type === 'avc1' || e.type === 'avc3') && k.avcC) {
      const c = k.avcC;
      return { codec: `${e.type}.${hex2(c[1])}${hex2(c[2])}${hex2(c[3])}`, description: c.slice(), entry: e };
    }
    if ((e.type === 'hvc1' || e.type === 'hev1') && k.hvcC) {
      const c = k.hvcC;
      const space = ['', 'A', 'B', 'C'][c[1] >> 6];
      const tier = (c[1] >> 5) & 1 ? 'H' : 'L';
      const profile = c[1] & 0x1f;
      const compat = reverseBits32(((c[2] << 24) | (c[3] << 16) | (c[4] << 8) | c[5]) >>> 0).toString(16).toUpperCase();
      const cons = Array.from(c.subarray(6, 12));
      while (cons.length && !cons[cons.length - 1]) cons.pop();
      const parts = [`${e.type}`, `${space}${profile}`, compat, `${tier}${c[12]}`, ...cons.map(hex2)];
      return { codec: parts.join('.'), description: c.slice(), entry: e };
    }
    if (e.type === 'vp09' && k.vpcC) {
      const c = k.vpcC; // full box: 4 bytes version/flags first
      return { codec: `vp09.${dec2(c[4])}.${dec2(c[5])}.${dec2(c[6] >> 4)}`, entry: e };
    }
    if (e.type === 'av01' && k.av1C) {
      const c = k.av1C;
      const profile = c[1] >> 5;
      const level = c[1] & 0x1f;
      const tier = c[2] >> 7 ? 'H' : 'M';
      const bits = (c[2] >> 6) & 1 ? ((c[2] >> 5) & 1 ? 12 : 10) : 8;
      return { codec: `av01.${profile}.${dec2(level)}${tier}.${dec2(bits)}`, description: c.slice(), entry: e };
    }
    throw new Error(`This video’s format (${e.type}) can’t be edited in the browser`);
  }

  // H.264 at a level that fits the picture size and frame rate; High, then Main, then Baseline.
  async function encoderConfig(w, h, fps, bitrate) {
    const mbs = Math.ceil(w / 16) * Math.ceil(h / 16);
    const rate = mbs * fps;
    const level = mbs <= 8192 && rate <= 245760 ? 0x28 : mbs <= 8704 && rate <= 522240 ? 0x2a : mbs <= 36864 && rate <= 983040 ? 0x33 : 0x34;
    const L = hex2(level);
    for (const profile of ['6400', '4D40', '42E0']) {
      for (const hw of ['prefer-hardware', 'no-preference', 'prefer-software']) {
        const config = {
          codec: `avc1.${profile}${L}`,
          width: w,
          height: h,
          bitrate,
          framerate: fps,
          hardwareAcceleration: hw,
          latencyMode: 'quality',
          avc: { format: 'avc' }
        };
        try {
          const s = await root.VideoEncoder.isConfigSupported(config);
          if (s && s.supported) return config;
        } catch (e) { /* try the next one */ }
      }
    }
    throw new Error('Your browser can’t make H.264 videos');
  }

  // ---------- writing the new video track ----------
  const { box, bytes, vf } = M;
  const u16 = (v) => bytes(2, (d) => d.setUint16(0, v));
  const u32 = (v) => bytes(4, (d) => d.setUint32(0, v >>> 0));

  function avc1Stsd(w, h, avcC) {
    const entry = box('avc1', [
      bytes(6), u16(1), bytes(16), u16(w), u16(h),
      u32(0x00480000), u32(0x00480000), u32(0), u16(1), bytes(32), u16(0x18), u16(0xffff),
      box('avcC', avcC),
      box('pasp', [u32(1), u32(1)])
    ]);
    return box('stsd', [vf(0, 0), u32(1), entry]);
  }

  function hdlrVide() {
    return box('hdlr', [vf(0, 0), u32(0), new TextEncoder().encode('vide'), bytes(12), new TextEncoder().encode('VideoHandler\0')]);
  }

  function makeTrack(chunksOut, avcC, w, h, timescale, language) {
    const toTs = (us) => Math.round((us * timescale) / 1e6);
    const pts = chunksOut.map((c) => toTs(c.ts));
    const order = pts.slice().sort((a, b) => a - b);
    let total = 0;
    for (const c of chunksOut) total += c.data.length;
    const u8 = new Uint8Array(total);
    const samples = [];
    let off = 0;
    chunksOut.forEach((c, i) => {
      u8.set(c.data, off);
      samples.push({ off, size: c.data.length, dur: 0, cto: pts[i] - order[i], sync: c.key, dts: order[i] });
      off += c.data.length;
    });
    for (let i = 0; i < samples.length - 1; i++) samples[i].dur = Math.max(1, samples[i + 1].dts - samples[i].dts);
    const last = samples[samples.length - 1];
    const lastSrc = chunksOut[chunksOut.length - 1].dur;
    last.dur = lastSrc ? Math.max(1, toTs(lastSrc)) : samples.length > 1 ? samples[samples.length - 2].dur : toTs(33333);

    // Group frames into ~half-second chunks so video and sound interleave.
    const chunks = [];
    let cur = null;
    samples.forEach((s, i) => {
      if (!cur || s.dts - cur.dts >= timescale / 2) {
        cur = { first: i, count: 0, dts: s.dts };
        chunks.push(cur);
      }
      cur.count++;
    });
    let mediaDuration = 0;
    for (const s of samples) mediaDuration += s.dur;
    return {
      f: { u8 },
      handler: 'vide',
      timescale,
      language,
      width: (w * 65536) >>> 0,
      height: (h * 65536) >>> 0,
      movieTimescale: 1000,
      edits: null,
      stsd: avc1Stsd(w, h, avcC),
      hdlr: hdlrVide(),
      minfOther: [box('vmhd', [vf(0, 1), bytes(8)])],
      samples,
      chunks,
      mediaDuration
    };
  }

  // Where the picture starts (in the track's own time), from its edit list.
  function startOf(track) {
    let delay = 0;
    for (const e of track.edits || []) {
      if (e.time === -1) { delay += (e.dur * track.timescale) / (track.movieTimescale || 1000); continue; }
      return { start: e.time, delay };
    }
    return { start: 0, delay };
  }

  function waitFor(codec) {
    return new Promise((resolve) => {
      const done = () => { codec.removeEventListener('dequeue', done); resolve(); };
      codec.addEventListener('dequeue', done);
    });
  }

  // ---------- mixing the header into YUV frames ----------
  // Matrix coefficients for turning the header's RGB into the video's own YUV.
  const KR = { bt709: [0.2126, 0.0722], bt470bg: [0.299, 0.114], smpte170m: [0.299, 0.114], bt2020: [0.2627, 0.0593], 'bt2020-ncl': [0.2627, 0.0593] };

  function yuvMixer(art, W, H) {
    let px;
    try {
      const c = new root.OffscreenCanvas(W, H);
      const g = c.getContext('2d');
      g.drawImage(art, 0, 0, W, H);
      px = g.getImageData(0, 0, W, H).data;
    } catch (e) {
      return null;
    }
    // Only the rows the header touches need work.
    let rows = 0;
    for (let y = H - 1; y >= 0 && !rows; y--) {
      for (let x = 0, i = y * W * 4 + 3; x < W; x++, i += 4) if (px[i]) { rows = y + 1; break; }
    }
    rows += rows % 2;
    if (!rows) return null;
    const cache = new Map(); // matrix + range -> converted header

    function convert(matrix, full) {
      const key = `${matrix}|${full}`;
      if (cache.has(key)) return cache.get(key);
      const [kr, kb] = KR[matrix] || KR.bt709;
      const kg = 1 - kr - kb;
      const ys = full ? 255 : 219, yo = full ? 0 : 16, cs = full ? 255 : 224;
      const n = W * rows;
      const A = new Uint8Array(n), Y = new Uint8Array(n);
      const cw = W >> 1, ch = rows >> 1;
      const cA = new Uint8Array(cw * ch), cU = new Uint8Array(cw * ch), cV = new Uint8Array(cw * ch);
      const yuv = (i) => {
        const r = px[i] / 255, gg = px[i + 1] / 255, b = px[i + 2] / 255;
        const l = kr * r + kg * gg + kb * b;
        return [l, (b - l) / (2 * (1 - kb)), (r - l) / (2 * (1 - kr))];
      };
      for (let i = 0; i < n; i++) {
        A[i] = px[i * 4 + 3];
        if (A[i]) Y[i] = Math.max(0, Math.min(255, Math.round(yo + ys * yuv(i * 4)[0])));
      }
      for (let cy = 0; cy < ch; cy++) {
        for (let cx = 0; cx < cw; cx++) {
          let a = 0, u = 0, v = 0;
          for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
            const i = (cy * 2 + dy) * W + cx * 2 + dx;
            const w = px[i * 4 + 3];
            if (!w) continue;
            const t = yuv(i * 4);
            a += w; u += t[1] * w; v += t[2] * w;
          }
          const j = cy * cw + cx;
          if (!a) continue;
          cA[j] = Math.round(a / 4);
          cU[j] = Math.max(0, Math.min(255, Math.round(128 + cs * (u / a))));
          cV[j] = Math.max(0, Math.min(255, Math.round(128 + cs * (v / a))));
        }
      }
      const out = { A, Y, cA, cU, cV, cw, ch };
      cache.set(key, out);
      return out;
    }

    const blend = (dst, p, o, a) => { dst[p] = (dst[p] * (255 - a) + o * a + 127) / 255; };
    let buf = null;

    async function mix(frame) {
      const vr = frame.visibleRect;
      const w = vr ? vr.width : frame.codedWidth;
      const h = vr ? vr.height : frame.codedHeight;
      if (w !== W || h !== H) return null; // different size: let the canvas scale it
      const size = frame.allocationSize();
      if (!buf || buf.length !== size) buf = new Uint8Array(size);
      const layout = await frame.copyTo(buf);
      const cs = frame.colorSpace || {};
      const o = convert(cs.matrix || 'bt709', !!cs.fullRange);
      const [yp, up, vp] = layout;
      for (let y = 0; y < rows; y++) {
        const row = yp.offset + y * yp.stride;
        const src = y * W;
        for (let x = 0; x < W; x++) {
          const a = o.A[src + x];
          if (a) blend(buf, row + x, o.Y[src + x], a);
        }
      }
      for (let y = 0; y < o.ch; y++) {
        for (let x = 0; x < o.cw; x++) {
          const j = y * o.cw + x;
          const a = o.cA[j];
          if (!a) continue;
          if (frame.format === 'NV12') {
            const p = up.offset + y * up.stride + x * 2;
            blend(buf, p, o.cU[j], a);
            blend(buf, p + 1, o.cV[j], a);
          } else {
            blend(buf, up.offset + y * up.stride + x, o.cU[j], a);
            blend(buf, vp.offset + y * vp.stride + x, o.cV[j], a);
          }
        }
      }
      const init = { format: frame.format, codedWidth: w, codedHeight: h, timestamp: frame.timestamp, layout };
      if (frame.duration) init.duration = frame.duration;
      if (frame.colorSpace) init.colorSpace = frame.colorSpace.toJSON ? frame.colorSpace.toJSON() : frame.colorSpace;
      return new root.VideoFrame(buf, init);
    }
    return { mix };
  }

  async function burn({ video, audio, overlay, onProgress }) {
    if (!root.VideoDecoder || !root.VideoEncoder) throw new Error('Your browser is too old to edit videos — update it and try again');
    const dc = decoderConfig(video);
    const decCfg = { codec: dc.codec, codedWidth: dc.entry.w, codedHeight: dc.entry.h };
    if (dc.description) decCfg.description = dc.description;
    // Software decoding hands back plain YUV frames the header can be mixed into.
    let ds = await root.VideoDecoder.isConfigSupported(Object.assign({}, decCfg, { hardwareAcceleration: 'prefer-software' })).catch(() => null);
    if (ds && ds.supported) decCfg.hardwareAcceleration = 'prefer-software';
    else ds = await root.VideoDecoder.isConfigSupported(decCfg).catch(() => null);
    if (!ds || !ds.supported) throw new Error('Your browser can’t read this video’s format');

    let W = (video.width >>> 16) || dc.entry.w;
    let H = (video.height >>> 16) || dc.entry.h;
    W -= W % 2;
    H -= H % 2;
    const ts = video.timescale;
    const n = video.samples.length;
    const seconds = video.mediaDuration / ts;
    const fps = Math.min(120, Math.max(1, Math.round((n / Math.max(seconds, 0.001)) * 100) / 100));
    let srcBytes = 0;
    for (const s of video.samples) srcBytes += s.size;
    const srcRate = (srcBytes * 8) / Math.max(seconds, 0.001);
    const bitrate = Math.round(Math.min(40e6, Math.max(6e6, srcRate * 1.8, W * H * fps * 0.12)));
    const encCfg = await encoderConfig(W, H, fps, bitrate);

    const art = await overlay(W, H);
    const canvas = new root.OffscreenCanvas(W, H);
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.imageSmoothingQuality = 'high';

    const out = [];
    let avcC = null;
    let failure = null;
    let fail;
    const failed = new Promise((resolve) => { fail = resolve; });
    const stop = (e) => { if (!failure) { failure = e || new Error('Video editing stopped'); fail(); } };

    const encoder = new root.VideoEncoder({
      output: (chunk, meta) => {
        if (meta && meta.decoderConfig && meta.decoderConfig.description && !avcC) {
          avcC = new Uint8Array(meta.decoderConfig.description instanceof ArrayBuffer
            ? meta.decoderConfig.description
            : meta.decoderConfig.description.buffer.slice(
              meta.decoderConfig.description.byteOffset,
              meta.decoderConfig.description.byteOffset + meta.decoderConfig.description.byteLength));
        }
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        out.push({ ts: chunk.timestamp, dur: chunk.duration || 0, key: chunk.type === 'key', data });
      },
      error: stop
    });
    encoder.configure(encCfg);

    // The header is mixed straight into the decoded YUV picture, so everything
    // outside it keeps the source's exact colours and colour tags. Frames in a
    // layout we can't edit directly go through a canvas instead.
    const mixer = yuvMixer(art, W, H);
    let made = 0;
    let lastKey = -Infinity;
    let pending = 0;
    let chain = Promise.resolve();
    const encodeFrame = (next, ts) => {
      const key = made === 0 || ts - lastKey >= 2e6;
      if (key) lastKey = ts;
      encoder.encode(next, { keyFrame: key });
      next.close();
      made++;
      if (onProgress) onProgress(Math.min(0.99, made / n));
    };
    const viaCanvas = (frame) => {
      ctx.drawImage(frame, 0, 0, W, H);
      ctx.drawImage(art, 0, 0, W, H);
      const init = { timestamp: frame.timestamp };
      if (frame.duration) init.duration = frame.duration;
      return new root.VideoFrame(canvas, init);
    };
    const handle = async (frame) => {
      try {
        if (failure || frame.timestamp < 0) return; // before the story starts (edit list)
        let next = null;
        if (mixer && (frame.format === 'I420' || frame.format === 'NV12')) {
          next = await mixer.mix(frame).catch(() => null);
        }
        if (failure) { if (next) next.close(); return; }
        encodeFrame(next || viaCanvas(frame), frame.timestamp);
      } catch (e) {
        stop(e);
      } finally {
        frame.close();
        pending--;
      }
    };
    const decoder = new root.VideoDecoder({
      output: (frame) => {
        pending++;
        chain = chain.then(() => handle(frame));
      },
      error: stop
    });
    decoder.configure(decCfg);

    const { start, delay } = startOf(video);
    const toUs = (t) => Math.round((t * 1e6) / ts);
    try {
      for (let i = 0; i < n; i++) {
        if (failure) break;
        const s = video.samples[i];
        decoder.decode(new root.EncodedVideoChunk({
          type: s.sync || i === 0 ? 'key' : 'delta',
          timestamp: toUs(s.dts + s.cto - start + delay),
          duration: toUs(s.dur),
          data: video.f.u8.subarray(s.off, s.off + s.size)
        }));
        while (!failure && (decoder.decodeQueueSize > 3 || encoder.encodeQueueSize > 3 || pending > 3)) {
          if (pending > 3) await Promise.race([chain, failed]);
          else await Promise.race([waitFor(decoder), waitFor(encoder), failed]);
        }
      }
      if (!failure) await Promise.race([decoder.flush(), failed]);
      if (!failure) await Promise.race([chain, failed]);
      if (!failure) await Promise.race([encoder.flush(), failed]);
    } catch (e) {
      stop(e);
    } finally {
      try { if (decoder.state !== 'closed') decoder.close(); } catch (e) { /* ignore */ }
      try { if (encoder.state !== 'closed') encoder.close(); } catch (e) { /* ignore */ }
      try { if (art.close) art.close(); } catch (e) { /* ignore */ }
    }
    if (failure) throw failure instanceof Error ? failure : new Error(String(failure));
    if (!out.length || !avcC) throw new Error('The edited video came out empty');

    const track = makeTrack(out, avcC, W, H, ts >= 1000 ? ts : 90000, video.language || 0x55c4);
    const result = M.build(audio ? [track, audio] : [track]);
    if (onProgress) onProgress(1);
    return { blob: result.blob, w: W, h: H, seconds, frames: out.length, hasAudio: !!audio };
  }

  // ---------- the header ----------
  // spec is measured on the page, in CSS pixels from the story frame's top-left:
  //   { frameW, user, timeText, avatar:{x,y,size}, name:{x,cy,size,weight,family}, time:{x,cy,size,weight,family,color} }
  // Anything missing falls back to Instagram's usual layout.
  const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
  function header(spec, W, H, avatarImg) {
    spec = spec || {};
    const c = new root.OffscreenCanvas(W, H);
    const g = c.getContext('2d');
    const k = W / (spec.frameW > 50 ? spec.frameW : 400);
    const av = spec.avatar && spec.avatar.size > 4 ? spec.avatar : { x: 16, y: 22, size: 32 };
    const nm = Object.assign({ x: av.x + av.size + 10, cy: av.y + av.size / 2, size: 14, weight: 600, family: FONT }, spec.name || {});
    const tm = spec.time || null;
    const bottom = Math.max(av.y + av.size, nm.cy + nm.size);

    // Instagram's soft dark shade at the top, so white text shows on bright videos.
    const gh = Math.min(H * 0.3, (bottom + 44) * k);
    const grad = g.createLinearGradient(0, 0, 0, gh);
    grad.addColorStop(0, 'rgba(0,0,0,0.42)');
    grad.addColorStop(0.55, 'rgba(0,0,0,0.16)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, W, gh);

    // Profile picture (round).
    const r = (av.size * k) / 2;
    const cx = av.x * k + r;
    const cy = av.y * k + r;
    g.save();
    g.beginPath();
    g.arc(cx, cy, r, 0, Math.PI * 2);
    g.closePath();
    g.clip();
    if (avatarImg) {
      const iw = avatarImg.width, ih = avatarImg.height;
      const s = Math.max((2 * r) / iw, (2 * r) / ih);
      g.imageSmoothingQuality = 'high';
      g.drawImage(avatarImg, cx - (iw * s) / 2, cy - (ih * s) / 2, iw * s, ih * s);
    } else {
      g.fillStyle = '#8e8e8e';
      g.fillRect(cx - r, cy - r, 2 * r, 2 * r);
      g.fillStyle = '#fff';
      g.font = `600 ${Math.round(r)}px ${FONT}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText((spec.user || '?').charAt(0).toUpperCase(), cx, cy + r * 0.04);
    }
    g.restore();
    g.save();
    g.beginPath();
    g.arc(cx, cy, r, 0, Math.PI * 2);
    g.lineWidth = Math.max(1, 0.6 * k);
    g.strokeStyle = 'rgba(255,255,255,0.18)';
    g.stroke();
    g.restore();

    // Username, then the time.
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    g.shadowColor = 'rgba(0,0,0,0.35)';
    g.shadowBlur = 2 * k;
    g.fillStyle = '#fff';
    g.font = `${nm.weight} ${nm.size * k}px ${nm.family || FONT}`;
    const user = spec.user || 'instagram';
    g.fillText(user, nm.x * k, nm.cy * k);
    const nameEnd = nm.x + g.measureText(user).width / k;
    if (spec.timeText) {
      const t = Object.assign({ x: nameEnd + 8, cy: nm.cy, size: nm.size, weight: 400, family: nm.family, color: 'rgba(255,255,255,0.7)' }, tm || {});
      if (t.x < nameEnd + 2) t.x = nameEnd + 8; // never on top of the name
      g.font = `${t.weight} ${t.size * k}px ${t.family || FONT}`;
      g.fillStyle = t.color || 'rgba(255,255,255,0.7)';
      g.fillText(spec.timeText, t.x * k, t.cy * k);
    }
    return c;
  }

  const api = { burn, decoderConfig, header };
  root.QISBurn = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
