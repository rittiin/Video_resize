const { app, BrowserWindow, ipcMain, dialog, shell, powerSaveBlocker, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, exec } = require('child_process');
const { FORMATS, EXT } = require('./formats');

// ---------- FFmpeg binaries (bundled) ----------
const unpack = (p) => p.replace('app.asar', 'app.asar.unpacked');
const FFMPEG = unpack(require('ffmpeg-static'));
const FFPROBE = unpack(require('ffprobe-static').path);

let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1240,
    height: 800,
    minWidth: 1000,
    minHeight: 640,
    title: 'Video Resizer',
    backgroundColor: '#eef2f7',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  killAll();
  app.quit();
});

const send = (ch, data) => {
  if (win && !win.isDestroyed()) win.webContents.send(ch, data);
};

// ---------- Settings ----------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
ipcMain.handle('settings:load', () => {
  try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; }
});
ipcMain.handle('settings:save', (_e, s) => {
  try { fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2)); } catch { /* ignore */ }
});

// ---------- Dialogs / shell ----------
ipcMain.handle('dialog:openFiles', async (_e, accept) => {
  const exts = (accept || ['video']).flatMap((k) => EXT[k] || []);
  const r = await dialog.showOpenDialog(win, {
    title: 'เลือกไฟล์',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Media', extensions: exts }, { name: 'All Files', extensions: ['*'] }]
  });
  return r.canceled ? [] : r.filePaths;
});
ipcMain.handle('dialog:openFolder', async (_e, title) => {
  const r = await dialog.showOpenDialog(win, { title: title || 'เลือกโฟลเดอร์', properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('shell:open', (_e, p) => shell.openPath(p));
ipcMain.handle('shell:showItem', (_e, p) => shell.showItemInFolder(p));
ipcMain.handle('shell:beep', () => shell.beep());
ipcMain.handle('system:shutdown', () => {
  const cmd = process.platform === 'win32'
    ? 'shutdown /s /t 0'
    : `osascript -e 'tell app "System Events" to shut down'`;
  exec(cmd);
});
ipcMain.handle('app:quit', () => app.quit());

// Native context menu; resolves with the chosen action id (or null)
ipcMain.handle('menu:popup', (_e, items) => new Promise((resolve) => {
  let chosen = null;
  const template = items.map((it) => (it.type === 'separator'
    ? { type: 'separator' }
    : { label: it.label, enabled: it.enabled !== false, click: () => { chosen = it.id; } }));
  Menu.buildFromTemplate(template).popup({ window: win, callback: () => setTimeout(() => resolve(chosen), 0) });
}));

// ---------- Scan ----------
function walk(dir, recursive, exts, out) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (recursive) walk(full, recursive, exts, out);
    } else if (e.isFile() && exts.has(path.extname(e.name).slice(1).toLowerCase())) {
      out.push(full);
    }
  }
}

// items: paths (folders or files) -> [{path, relDir, size}]
ipcMain.handle('scan', (_e, items, recursive, accept) => {
  const exts = new Set((accept || ['video']).flatMap((k) => EXT[k] || []));
  const result = [];
  for (const item of items) {
    let st;
    try { st = fs.statSync(item); } catch { continue; }
    if (st.isDirectory()) {
      const found = [];
      walk(item, recursive, exts, found);
      for (const f of found) {
        result.push({ path: f, relDir: path.relative(item, path.dirname(f)), size: fs.statSync(f).size });
      }
    } else if (exts.has(path.extname(item).slice(1).toLowerCase())) {
      result.push({ path: item, relDir: '', size: st.size });
    }
  }
  return result;
});

// ---------- Probe ----------
function run(cmd, args) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', (e) => resolve({ code: -1, out, err: String(e) }));
    p.on('close', (code) => resolve({ code, out, err }));
  });
}

const probeCache = new Map();
async function probe(file) {
  if (probeCache.has(file)) return probeCache.get(file);
  const r = await run(FFPROBE, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]);
  let info = { ok: false };
  try {
    const j = JSON.parse(r.out);
    const streams = j.streams || [];
    const v = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
    const a = streams.find((s) => s.codec_type === 'audio');
    let w = 0, h = 0;
    if (v) {
      let rot = 0;
      if (v.tags && v.tags.rotate) rot = parseInt(v.tags.rotate, 10) || 0;
      for (const sd of v.side_data_list || []) if (sd.rotation !== undefined) rot = sd.rotation;
      w = v.width; h = v.height;
      if (Math.abs(rot) % 180 === 90) [w, h] = [h, w];
    }
    if (v || a) {
      info = {
        ok: true, hasVideo: !!v, hasAudio: !!a, width: w, height: h,
        vcodec: v ? v.codec_name : null, acodec: a ? a.codec_name : null,
        duration: parseFloat(j.format && j.format.duration) || parseFloat(v && v.duration) || 0
      };
    }
  } catch { /* ignore */ }
  probeCache.set(file, info);
  return info;
}
ipcMain.handle('probe', (_e, file) => probe(file));

// ---------- Hardware encoder detection ----------
const HW_CANDIDATES = process.platform === 'darwin'
  ? { h264: ['h264_videotoolbox'], hevc: ['hevc_videotoolbox'] }
  : { h264: ['h264_nvenc', 'h264_qsv', 'h264_amf'], hevc: ['hevc_nvenc', 'hevc_qsv', 'hevc_amf'] };

let encodersPromise = null;
function detectEncoders() {
  if (encodersPromise) return encodersPromise;
  encodersPromise = (async () => {
    const result = { h264: null, hevc: null };
    for (const codec of ['h264', 'hevc']) {
      for (const enc of HW_CANDIDATES[codec]) {
        const pix = enc.endsWith('_qsv') ? 'nv12' : 'yuv420p';
        const r = await run(FFMPEG, [
          '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=640x360:d=0.5',
          '-frames:v', '5', '-pix_fmt', pix, '-c:v', enc, '-f', 'null', '-'
        ]);
        if (r.code === 0) { result[codec] = enc; break; }
      }
    }
    return result;
  })();
  return encodersPromise;
}
ipcMain.handle('encoders', () => detectEncoders());

// ---------- Encoding parameters ----------
const CRF = {
  h264: { high: 20, medium: 23, small: 27 },
  hevc: { high: 22, medium: 26, small: 30 },
  vp9: { high: 28, medium: 33, small: 38 }
};
const MPEG4_Q = { high: 3, medium: 5, small: 8 };
// H.264 bitrate (kbps) by output short side
const BITRATE = {
  2160: { high: 40000, medium: 25000, small: 15000 },
  1440: { high: 20000, medium: 12000, small: 8000 },
  1080: { high: 10000, medium: 6000, small: 4000 },
  720: { high: 6000, medium: 3500, small: 2000 },
  480: { high: 2500, medium: 1500, small: 1000 },
  360: { high: 1200, medium: 800, small: 500 }
};
const X26X_SPEED = { fast: 'veryfast', balanced: 'medium', quality: 'slow' };
const VP9_SPEED = { fast: '5', balanced: '3', quality: '1' };
const NVENC_SPEED = { fast: 'p2', balanced: 'p5', quality: 'p7' };

function bitrateFor(shortSide, quality) {
  const keys = Object.keys(BITRATE).map(Number).sort((a, b) => a - b);
  const k = keys.find((x) => x >= shortSide) || keys[keys.length - 1];
  return BITRATE[k][quality] || BITRATE[k].medium;
}
const shortScale = (t) => `scale=w='if(gt(iw,ih),-2,${t})':h='if(gt(iw,ih),${t},-2)':flags=lanczos`;

// Video codec args (without filters/inputs)
function videoCodecArgs(vcodec, s, outShort, hwEnc) {
  const q = s.quality || 'medium';
  const args = [];
  if (vcodec === 'h264' || vcodec === 'hevc') {
    if (hwEnc) {
      let kbps = bitrateFor(outShort, q);
      if (vcodec === 'hevc') kbps = Math.round(kbps * 0.6);
      args.push('-c:v', hwEnc, '-pix_fmt', hwEnc.endsWith('_qsv') ? 'nv12' : 'yuv420p');
      if (hwEnc.endsWith('_nvenc')) args.push('-preset', NVENC_SPEED[s.speed] || 'p5', '-rc', 'vbr');
      if (hwEnc.endsWith('_amf')) args.push('-quality', 'balanced', '-rc', 'vbr_peak');
      args.push('-b:v', `${kbps}k`, '-maxrate', `${Math.round(kbps * 1.5)}k`, '-bufsize', `${kbps * 2}k`);
    } else {
      args.push('-c:v', vcodec === 'hevc' ? 'libx265' : 'libx264',
        '-preset', X26X_SPEED[s.speed] || 'medium', '-crf', String(CRF[vcodec][q]), '-pix_fmt', 'yuv420p');
      if (vcodec === 'hevc') args.push('-x265-params', 'log-level=error');
    }
    if (vcodec === 'hevc') args.push('-tag:v', 'hvc1');
  } else if (vcodec === 'vp9') {
    args.push('-c:v', 'libvpx-vp9', '-crf', String(CRF.vp9[q]), '-b:v', '0', '-row-mt', '1',
      '-deadline', 'good', '-cpu-used', VP9_SPEED[s.speed] || '3', '-pix_fmt', 'yuv420p');
  } else if (vcodec === 'mpeg4') {
    args.push('-c:v', 'mpeg4', '-q:v', String(MPEG4_Q[q]), '-vtag', 'xvid', '-pix_fmt', 'yuv420p');
  } else if (vcodec === 'wmv2') {
    const kbps = Math.round(bitrateFor(outShort, q) * 1.5);
    args.push('-c:v', 'wmv2', '-b:v', `${kbps}k`, '-pix_fmt', 'yuv420p');
  }
  return args;
}

function audioCodecForVideo(fmt) {
  if (fmt === 'webm') return 'libopus';
  if (fmt === 'avi') return 'libmp3lame';
  if (fmt === 'wmv') return 'wmav2';
  return 'aac';
}

// ---------- Running ffmpeg ----------
const procs = new Map(); // taskId -> child process
const cancelled = new Set();
let blockerId = null;

function updateBlocker() {
  if (procs.size > 0 && blockerId === null) blockerId = powerSaveBlocker.start('prevent-app-suspension');
  if (procs.size === 0 && blockerId !== null) { powerSaveBlocker.stop(blockerId); blockerId = null; }
}
function killAll() {
  for (const [id, p] of procs) { cancelled.add(id); try { p.kill('SIGKILL'); } catch { /* ignore */ } }
}
ipcMain.handle('task:cancelAll', () => killAll());
ipcMain.handle('task:cancel', (_e, id) => {
  const p = procs.get(id);
  cancelled.add(id);
  if (p) { try { p.kill('SIGKILL'); } catch { /* ignore */ } }
});

function ffmpeg(id, args, duration) {
  return new Promise((resolve) => {
    const full = ['-hide_banner', '-y', ...args.slice(0, -1), '-progress', 'pipe:1', '-nostats', args[args.length - 1]];
    const p = spawn(FFMPEG, full, { windowsHide: true });
    procs.set(id, p);
    updateBlocker();
    let buf = '', errTail = '', speed = '', last = 0;
    p.stdout.on('data', (d) => {
      buf += d.toString();
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      for (const line of lines) {
        const i = line.indexOf('=');
        if (i < 0) continue;
        const k = line.slice(0, i).trim(), v = line.slice(i + 1).trim();
        if (k === 'speed') speed = v;
        else if ((k === 'out_time_us' || k === 'out_time_ms') && duration > 0) {
          const t = Number(v) / 1e6;
          const now = Date.now();
          if (!isNaN(t) && now - last > 200) {
            last = now;
            send('task:progress', { id, pct: Math.min(1, Math.max(0, t / duration)), speed });
          }
        }
      }
    });
    p.stderr.on('data', (d) => { errTail = (errTail + d.toString()).slice(-3000); });
    const done = (code, err) => {
      procs.delete(id);
      updateBlocker();
      resolve({ code, err });
    };
    p.on('error', (e) => done(-1, String(e)));
    p.on('close', (code) => done(code, errTail));
  });
}

function uniquePath(p, overwrite, inputs) {
  const isInput = (x) => inputs.some((i) => path.resolve(i) === path.resolve(x));
  if (!isInput(p) && (overwrite || !fs.existsSync(p))) return p;
  const dir = path.dirname(p), ext = path.extname(p), base = path.basename(p, ext);
  let n = 1, cand;
  do { cand = path.join(dir, `${base} (${n++})${ext}`); } while (fs.existsSync(cand) || isInput(cand));
  return cand;
}

function outDirFor(t, input, res) {
  const o = t.out || {};
  if (!o.dir) return path.dirname(input.path);
  let dir = o.dir;
  if (o.perResFolder && res) dir = path.join(dir, `${res}p`);
  if (o.keepStructure && input.relDir) dir = path.join(dir, input.relDir);
  return dir;
}

function trimArgs(input, duration) {
  const start = Number(input.start) || 0;
  const end = Number(input.end) || 0;
  const pre = start > 0 ? ['-ss', String(start)] : [];
  const post = [];
  let dur = duration;
  if (end > start) { post.push('-t', String(end - start)); dur = end - start; } else if (start > 0) dur = Math.max(0, duration - start);
  return { pre, post, dur };
}

const errMsg = (r) => (r.err || '').trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' | ') || `ffmpeg exit ${r.code}`;
const stamp = () => {
  const d = new Date(), z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
};

// ---------- Task runner ----------
// task: { id, format, kind, inputs:[{path, relDir, start, end}], resolution, settings, out:{dir, keepStructure, perResFolder}, overwrite }
async function runTask(t) {
  const fmt = FORMATS[t.format];
  const s = t.settings || {};
  if (!fmt) return { status: 'error', message: 'ไม่รู้จักรูปแบบไฟล์' };
  const encoders = s.hw ? await detectEncoders() : {};

  if (t.kind === 'joinVideo' || t.kind === 'joinAudio') return runJoin(t, fmt, s, encoders);

  const input = t.inputs[0];
  const info = await probe(input.path);
  if (!info.ok) return { status: 'error', message: 'อ่านไฟล์ไม่ได้ หรือไม่รองรับไฟล์นี้' };
  const name = path.basename(input.path, path.extname(input.path));
  const { pre, post, dur } = trimArgs(input, info.duration);
  let args, outName, res = 0, swArgs = null;

  if (t.kind === 'video') {
    if (!info.hasVideo) return { status: 'error', message: 'ไฟล์นี้ไม่มีภาพวิดีโอ' };
    res = Number(t.resolution) || 0;
    const srcShort = Math.min(info.width, info.height);
    if (res && s.skipUpscale && srcShort < res) {
      return { status: 'skipped', message: `ต้นฉบับ ${info.width}×${info.height} เล็กกว่า ${res}p` };
    }
    const outShort = res || srcShort;
    const vcodec = s.vcodec || fmt.vcodecs[0];
    const hwEnc = fmt.hw && s.hw ? encoders[vcodec] : null;
    const build = (hw) => {
      const a = [...pre, '-i', input.path, ...post, '-map', '0:v:0'];
      if (!s.mute) a.push('-map', '0:a?');
      if (res) a.push('-vf', shortScale(res));
      if (s.fps && s.fps !== 'source') a.push('-r', String(s.fps));
      a.push(...videoCodecArgs(vcodec, s, outShort, hw));
      if (s.mute) a.push('-an');
      else a.push('-c:a', audioCodecForVideo(t.format), '-b:a', `${s.abitrate || 160}k`);
      if (t.format === 'mp4' || t.format === 'mov') a.push('-movflags', '+faststart');
      return a;
    };
    args = build(hwEnc);
    if (hwEnc) swArgs = build(null);
    outName = `${name}${res ? `_${res}p` : ''}.${fmt.ext}`;
  } else if (t.kind === 'gif') {
    if (!info.hasVideo) return { status: 'error', message: 'ไฟล์นี้ไม่มีภาพวิดีโอ' };
    const w = Number(s.width) || 0;
    const chain = `fps=${s.fps || 15}${w ? `,scale=${w}:-1:flags=lanczos` : ''},split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5`;
    args = [...pre, '-i', input.path, ...post, '-filter_complex', chain, '-an', '-loop', '0'];
    outName = `${name}.gif`;
  } else if (t.kind === 'audio') {
    if (!info.hasAudio) return { status: 'error', message: 'ไฟล์นี้ไม่มีเสียง' };
    args = [...pre, '-i', input.path, ...post, '-vn', '-map', '0:a:0', '-c:a', fmt.acodec];
    if (fmt.bitrate) args.push('-b:a', `${s.abitrate || 192}k`);
    if (s.samplerate && s.samplerate !== 'source') args.push('-ar', String(s.samplerate));
    if (s.channels && s.channels !== 'source') args.push('-ac', String(s.channels));
    if (s.normalize) args.push('-af', 'loudnorm=I=-16:TP=-1.5:LRA=11');
    if (t.format === 'm4a') args.push('-movflags', '+faststart');
    outName = `${name}.${fmt.ext}`;
  } else if (t.kind === 'image') {
    const n = Number(s.size) || 0;
    args = ['-i', input.path];
    if (n) args.push('-vf', `scale=w='if(gt(iw,ih),min(${n},iw),-1)':h='if(gt(iw,ih),-1,min(${n},ih))':flags=lanczos`);
    args.push('-frames:v', '1', '-update', '1');
    const q = s.quality || 'high';
    if (t.format === 'jpg') args.push('-q:v', String({ high: 2, medium: 5, small: 9 }[q]));
    if (t.format === 'webp') args.push('-c:v', 'libwebp', '-quality', String({ high: 90, medium: 78, small: 60 }[q]));
    if (t.format === 'png') args.push('-compression_level', '9');
    outName = `${name}.${fmt.ext}`;
  } else {
    return { status: 'error', message: 'ไม่รองรับงานประเภทนี้' };
  }

  const dir = outDirFor(t, input, res);
  fs.mkdirSync(dir, { recursive: true });
  const outPath = uniquePath(path.join(dir, outName), t.overwrite, [input.path]);
  return finishEncode(t.id, args, swArgs, outPath, dur);
}

async function finishEncode(id, args, swArgs, outPath, dur) {
  cancelled.delete(id);
  let r = await ffmpeg(id, [...args, outPath], dur);
  if (r.code !== 0 && swArgs && !cancelled.has(id)) {
    send('task:progress', { id, pct: 0, speed: '', note: 'ฮาร์ดแวร์ใช้ไม่ได้ เปลี่ยนเป็น CPU' });
    r = await ffmpeg(id, [...swArgs, outPath], dur);
  }
  if (cancelled.has(id)) {
    cancelled.delete(id);
    try { fs.unlinkSync(outPath); } catch { /* ignore */ }
    return { status: 'cancelled' };
  }
  if (r.code !== 0) {
    try { fs.unlinkSync(outPath); } catch { /* ignore */ }
    return { status: 'error', message: errMsg(r) };
  }
  let size = 0;
  try { size = fs.statSync(outPath).size; } catch { /* ignore */ }
  return { status: 'done', outPath, size };
}

async function runJoin(t, fmt, s, encoders) {
  if (t.inputs.length < 2) return { status: 'error', message: 'ต้องมีอย่างน้อย 2 ไฟล์' };
  const infos = [];
  for (const inp of t.inputs) {
    const info = await probe(inp.path);
    if (!info.ok) return { status: 'error', message: `อ่านไฟล์ไม่ได้: ${path.basename(inp.path)}` };
    infos.push(info);
  }
  const total = infos.reduce((a, i) => a + i.duration, 0);
  const outDir = t.out && t.out.dir ? t.out.dir : path.dirname(t.inputs[0].path);
  fs.mkdirSync(outDir, { recursive: true });
  const inputPaths = t.inputs.map((i) => i.path);

  if (t.kind === 'joinAudio') {
    const outFmt = s.outFormat || 'mp3';
    const ac = { mp3: 'libmp3lame', m4a: 'aac', wav: 'pcm_s16le', flac: 'flac' }[outFmt];
    if (infos.some((i) => !i.hasAudio)) return { status: 'error', message: 'มีบางไฟล์ไม่มีเสียง' };
    const args = [];
    t.inputs.forEach((inp) => args.push('-i', inp.path));
    const fc = infos.map((_, i) => `[${i}:a:0]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`).join(';')
      + ';' + infos.map((_, i) => `[a${i}]`).join('') + `concat=n=${infos.length}:v=0:a=1[out]`;
    args.push('-filter_complex', fc, '-map', '[out]', '-c:a', ac);
    if (outFmt === 'mp3' || outFmt === 'm4a') args.push('-b:a', `${s.abitrate || 192}k`);
    const outPath = uniquePath(path.join(outDir, `joined_${stamp()}.${outFmt}`), false, inputPaths);
    return finishEncode(t.id, args, null, outPath, total);
  }

  // joinVideo
  if (infos.some((i) => !i.hasVideo)) return { status: 'error', message: 'มีบางไฟล์ไม่มีภาพวิดีโอ' };
  const res = Number(s.resolution) || 1080;
  const long = Math.round((res * 16) / 9 / 2) * 2;
  const portrait = infos[0].height > infos[0].width;
  const W = portrait ? res : long, H = portrait ? long : res;
  const fps = Number(s.fps) || 30;
  const vcodec = s.vcodec || 'h264';
  const hwEnc = s.hw ? encoders[vcodec] : null;

  const build = (hw) => {
    const a = [];
    const audioIdx = [];
    t.inputs.forEach((inp) => a.push('-i', inp.path));
    let extra = t.inputs.length;
    infos.forEach((info) => {
      if (info.hasAudio) audioIdx.push(null);
      else {
        a.push('-f', 'lavfi', '-t', String(info.duration || 1), '-i', 'anullsrc=r=48000:cl=stereo');
        audioIdx.push(extra++);
      }
    });
    const parts = infos.map((_, i) => {
      const ain = audioIdx[i] === null ? `${i}:a:0` : `${audioIdx[i]}:a`;
      return `[${i}:v:0]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p[v${i}];`
        + `[${ain}]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`;
    });
    const fc = parts.join(';') + ';' + infos.map((_, i) => `[v${i}][a${i}]`).join('') + `concat=n=${infos.length}:v=1:a=1[v][a]`;
    a.push('-filter_complex', fc, '-map', '[v]', '-map', '[a]',
      ...videoCodecArgs(vcodec, s, res, hw), '-c:a', 'aac', '-b:a', `${s.abitrate || 160}k`, '-movflags', '+faststart');
    return a;
  };
  const outPath = uniquePath(path.join(outDir, `joined_${stamp()}.mp4`), false, inputPaths);
  return finishEncode(t.id, build(hwEnc), hwEnc ? build(null) : null, outPath, total);
}

ipcMain.handle('task:run', (_e, t) => runTask(t).catch((e) => ({ status: 'error', message: String((e && e.message) || e) })));
