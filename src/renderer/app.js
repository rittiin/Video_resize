(() => {
  'use strict';
  const vr = window.vr; // exposed by preload (local name inside IIFE, no global redeclare)
  const { FORMATS, GROUPS, CODEC_LABEL, DEFAULTS } = window.VR_FORMATS;
  const $ = (id) => document.getElementById(id);

  // ---------------- helpers ----------------
  const fmtSize = (b) => {
    if (!b) return '-';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
    return `${b.toFixed(i > 1 ? 1 : 0)} ${u[i]}`;
  };
  const fmtTime = (s) => {
    if (s == null || !isFinite(s)) return '-';
    s = Math.max(0, Math.round(s));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    const z = (n) => String(n).padStart(2, '0');
    return h ? `${h}:${z(m)}:${z(x)}` : `${z(m)}:${z(x)}`;
  };
  const parseTime = (str) => {
    str = String(str || '').trim();
    if (!str) return 0;
    const parts = str.split(':').map(Number);
    if (parts.some(isNaN)) return NaN;
    return parts.reduce((a, p) => a * 60 + p, 0);
  };
  const baseName = (p) => p.split(/[\\/]/).pop();
  const dirName = (p) => p.replace(/[\\/][^\\/]*$/, '');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const shortLabel = (f) => f.short || f.label;
  let uid = 1;

  // ---------------- state ----------------
  const settings = {
    outputDir: null, concurrency: 1, overwrite: false, notify: true, sound: true,
    afterDone: 'none', recursive: true, keepStructure: true, perResFolder: true,
    formatSettings: {}, collapsed: {}
  };
  const tasks = []; // {id, format, kind, inputs, resolution, settings, out, overwrite, status, pct, speed, message, outPath, size, srcSize}
  const selected = new Set();
  let encoders = { h264: null, hevc: null };
  let queue = { running: false, stopping: false, active: 0, startedAt: 0, timer: null };

  const save = () => vr.saveSettings(settings);

  // ---------------- sidebar ----------------
  function renderSidebar() {
    const sb = $('sidebar');
    sb.innerHTML = GROUPS.map((g) => {
      const items = Object.entries(FORMATS).filter(([, f]) => f.group === g.key);
      return `<div class="cat ${settings.collapsed[g.key] ? 'collapsed' : ''}" data-group="${g.key}">
        <button class="cat-head"><span>${g.icon}</span> ${g.label}<span class="arrow">▼</span></button>
        <div class="tiles">${items.map(([k, f]) => `
          <button class="tile" data-format="${k}" title="${esc(f.desc)}">
            <div class="tile-ico" style="background:${f.color}">${esc(shortLabel(f))}</div>
            <div class="tile-label">${f.group === 'tools' ? esc(f.label) : '→ ' + esc(f.label)}</div>
          </button>`).join('')}
        </div></div>`;
    }).join('');
    sb.querySelectorAll('.cat-head').forEach((h) => h.addEventListener('click', () => {
      const cat = h.parentElement, g = cat.dataset.group;
      cat.classList.toggle('collapsed');
      settings.collapsed[g] = cat.classList.contains('collapsed');
      save();
    }));
    sb.querySelectorAll('.tile').forEach((t) => t.addEventListener('click', () => openAdd(t.dataset.format)));
  }

  // ---------------- task list ----------------
  function outLabel(t) {
    const f = FORMATS[t.format], s = t.settings;
    if (t.kind === 'video') return `${f.label} · ${t.resolution ? t.resolution + 'p' : 'ขนาดเดิม'} · ${CODEC_LABEL[s.vcodec] || ''}`;
    if (t.kind === 'gif') return `GIF · ${s.width ? s.width + 'px' : 'ขนาดเดิม'} · ${s.fps}fps`;
    if (t.kind === 'audio') return `${f.label}${FORMATS[t.format].bitrate ? ' · ' + s.abitrate + 'kbps' : ''}`;
    if (t.kind === 'image') return `${f.label}${Number(s.size) ? ' · ' + s.size + 'px' : ''}`;
    if (t.kind === 'joinVideo') return `MP4 · ${s.resolution}p · ${CODEC_LABEL[s.vcodec]}`;
    if (t.kind === 'joinAudio') return `${String(s.outFormat).toUpperCase()}`;
    return f.label;
  }
  function statusHtml(t) {
    switch (t.status) {
      case 'running': {
        const p = Math.round((t.pct || 0) * 100);
        return `<div class="st-bar"><div style="width:${p}%"></div><span>${p}%${t.speed ? ' · ' + esc(t.speed) : ''}</span></div>${t.note ? `<div class="src-sub">${esc(t.note)}</div>` : ''}`;
      }
      case 'done': {
        const ratio = t.srcSize && t.size ? Math.round((t.size / t.srcSize) * 100) : null;
        return `<span class="st done">✓ เสร็จแล้ว</span><div class="src-sub">${fmtSize(t.size)}${ratio != null ? ` (${ratio}% ของต้นฉบับ)` : ''}</div>`;
      }
      case 'skipped': return `<span class="st skipped" title="${esc(t.message)}">↷ ข้าม</span><div class="src-sub">${esc(t.message)}</div>`;
      case 'error': return `<span class="st error" title="${esc(t.message)}">✗ ผิดพลาด</span><div class="src-sub">${esc((t.message || '').slice(0, 90))}</div>`;
      case 'cancelled': return '<span class="st cancelled">⏹ หยุดแล้ว</span>';
      default: return '<span class="st pending">รอดำเนินการ</span>';
    }
  }
  function destHtml(t) {
    if (t.status === 'done' && t.outPath) return `<div>${esc(baseName(t.outPath))}</div><div class="dst-sub">${esc(dirName(t.outPath))}</div>`;
    const d = t.out.dir || 'โฟลเดอร์เดียวกับต้นฉบับ';
    return `<div class="dst-sub">${esc(d)}</div>`;
  }
  function rowHtml(t) {
    const f = FORMATS[t.format];
    const isJoin = t.kind.startsWith('join');
    const src = isJoin ? `${f.label} ${t.inputs.length} ไฟล์` : baseName(t.inputs[0].path);
    const sub = isJoin ? t.inputs.map((i) => baseName(i.path)).join(', ') : dirName(t.inputs[0].path);
    const trim = !isJoin && (t.inputs[0].start || t.inputs[0].end) ? ` ✂ ${fmtTime(t.inputs[0].start || 0)}–${t.inputs[0].end ? fmtTime(t.inputs[0].end) : 'จบ'}` : '';
    return `<tr data-id="${t.id}" class="${selected.has(t.id) ? 'sel' : ''}">
      <td><div class="mini-ico" style="background:${f.color}">${esc(shortLabel(f))}</div></td>
      <td><div class="src-name">${esc(src)}</div><div class="src-sub">${esc(sub)}${trim}</div></td>
      <td>${fmtSize(t.srcSize)}</td>
      <td>${esc(outLabel(t))}</td>
      <td class="status">${statusHtml(t)}</td>
      <td class="dst">${destHtml(t)}</td>
    </tr>`;
  }
  function renderTasks() {
    $('taskBody').innerHTML = tasks.map(rowHtml).join('');
    $('emptyState').classList.toggle('hidden', tasks.length > 0);
    updateStatusBar();
  }
  function updateRow(t) {
    const row = document.querySelector(`tr[data-id="${t.id}"]`);
    if (!row) return;
    if (t.status === 'running') {
      const bar = row.querySelector('.st-bar');
      if (bar && !t.note) {
        const p = Math.round((t.pct || 0) * 100);
        bar.firstElementChild.style.width = p + '%';
        bar.lastElementChild.textContent = `${p}%${t.speed ? ' · ' + t.speed : ''}`;
        return;
      }
    }
    row.outerHTML = rowHtml(t);
  }
  function updateStatusBar() {
    const done = tasks.filter((t) => t.status === 'done').length;
    $('sbCount').textContent = `${tasks.length} งาน · เสร็จ ${done}`;
    $('sbOut').textContent = '📁 ' + (settings.outputDir || 'โฟลเดอร์เดียวกับต้นฉบับ');
    $('sbOut').title = settings.outputDir || '';
    $('tbStart').disabled = queue.running;
    $('tbStop').disabled = !queue.running;
  }

  // selection
  let lastClicked = null;
  $('taskBody').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    const id = Number(tr.dataset.id);
    if (e.shiftKey && lastClicked != null) {
      const a = tasks.findIndex((t) => t.id === lastClicked), b = tasks.findIndex((t) => t.id === id);
      const [lo, hi] = a < b ? [a, b] : [b, a];
      for (let i = lo; i <= hi; i++) selected.add(tasks[i].id);
    } else if (e.metaKey || e.ctrlKey) {
      selected.has(id) ? selected.delete(id) : selected.add(id);
      lastClicked = id;
    } else {
      selected.clear(); selected.add(id); lastClicked = id;
    }
    document.querySelectorAll('#taskBody tr').forEach((r) => r.classList.toggle('sel', selected.has(Number(r.dataset.id))));
  });
  $('taskBody').addEventListener('dblclick', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    const t = tasks.find((x) => x.id === Number(tr.dataset.id));
    if (t.status === 'done' && t.outPath) vr.openPath(t.outPath);
    else vr.showItem(t.inputs[0].path);
  });
  $('taskBody').addEventListener('contextmenu', async (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    e.preventDefault();
    const id = Number(tr.dataset.id);
    if (!selected.has(id)) {
      selected.clear(); selected.add(id);
      document.querySelectorAll('#taskBody tr').forEach((r) => r.classList.toggle('sel', selected.has(Number(r.dataset.id))));
    }
    const t = tasks.find((x) => x.id === id);
    const action = await vr.popupMenu([
      { id: 'play', label: 'เปิดไฟล์ผลลัพธ์', enabled: t.status === 'done' },
      { id: 'reveal', label: 'แสดงไฟล์ผลลัพธ์ในโฟลเดอร์', enabled: t.status === 'done' },
      { id: 'source', label: 'แสดงไฟล์ต้นฉบับในโฟลเดอร์' },
      { type: 'separator' },
      { id: 'retry', label: 'แปลงใหม่อีกครั้ง', enabled: t.status !== 'running' && t.status !== 'pending' },
      { id: 'stop', label: 'หยุดงานนี้', enabled: t.status === 'running' },
      { type: 'separator' },
      { id: 'remove', label: 'ลบออกจากรายการ', enabled: t.status !== 'running' }
    ]);
    if (action === 'play') vr.openPath(t.outPath);
    if (action === 'reveal') vr.showItem(t.outPath);
    if (action === 'source') vr.showItem(t.inputs[0].path);
    if (action === 'stop') vr.cancelTask(t.id);
    if (action === 'retry') {
      tasks.filter((x) => selected.has(x.id) && x.status !== 'running').forEach((x) => Object.assign(x, { status: 'pending', pct: 0, message: '', outPath: null, size: 0 }));
      renderTasks();
      if (queue.running) pump();
    }
    if (action === 'remove') removeSelected();
  });

  function removeSelected() {
    for (let i = tasks.length - 1; i >= 0; i--) {
      if (selected.has(tasks[i].id) && tasks[i].status !== 'running') tasks.splice(i, 1);
    }
    selected.clear();
    renderTasks();
  }

  // ---------------- toolbar ----------------
  $('tbRemove').onclick = () => {
    if (!selected.size) return alert('กรุณาคลิกเลือกงานที่ต้องการลบก่อน');
    removeSelected();
  };
  $('tbClear').onclick = () => {
    if (!tasks.length) return;
    if (!confirm('ล้างรายการงานทั้งหมด (ยกเว้นงานที่กำลังแปลง)?')) return;
    for (let i = tasks.length - 1; i >= 0; i--) if (tasks[i].status !== 'running') tasks.splice(i, 1);
    selected.clear();
    renderTasks();
  };
  $('tbOutput').onclick = async () => {
    if (settings.outputDir) return vr.openPath(settings.outputDir);
    const last = [...tasks].reverse().find((t) => t.outPath);
    if (last) return vr.showItem(last.outPath);
    pickGlobalOutput();
  };
  async function pickGlobalOutput() {
    const p = await vr.openFolder('เลือกโฟลเดอร์ปลายทาง');
    if (p) { settings.outputDir = p; save(); updateStatusBar(); }
    return p;
  }
  $('sbChangeOut').onclick = pickGlobalOutput;
  $('tbStart').onclick = startQueue;
  $('tbStop').onclick = stopQueue;
  $('afterDone').onchange = (e) => { settings.afterDone = e.target.value; save(); };
  document.addEventListener('keydown', (e) => {
    if (document.querySelector('.modal:not(.hidden)')) {
      if (e.key === 'Escape') closeModals();
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && selected.size) removeSelected();
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      tasks.forEach((t) => selected.add(t.id));
      renderTasks();
    }
  });

  // ---------------- queue ----------------
  function startQueue() {
    if (queue.running) return;
    tasks.forEach((t) => { if (t.status === 'error' || t.status === 'cancelled') Object.assign(t, { status: 'pending', pct: 0, message: '' }); });
    if (!tasks.some((t) => t.status === 'pending')) {
      alert(tasks.length ? 'ไม่มีงานที่รอแปลง (คลิกขวาที่งาน → "แปลงใหม่อีกครั้ง" เพื่อแปลงซ้ำ)' : 'ยังไม่มีงาน — คลิกเลือกรูปแบบไฟล์ทางซ้ายเพื่อเพิ่มงาน');
      return;
    }
    queue = { running: true, stopping: false, active: 0, startedAt: Date.now(), timer: null, doneCount: 0 };
    queue.timer = setInterval(() => { $('sbTime').textContent = '⏱ ' + fmtTime((Date.now() - queue.startedAt) / 1000); }, 1000);
    renderTasks();
    pump();
  }
  function stopQueue() {
    if (!queue.running) return;
    queue.stopping = true;
    vr.cancelAll();
  }
  function pump() {
    while (queue.running && !queue.stopping && queue.active < Number(settings.concurrency || 1)) {
      const t = tasks.find((x) => x.status === 'pending');
      if (!t) break;
      runOne(t);
    }
    if (queue.running && queue.active === 0) finishQueue();
  }
  async function runOne(t) {
    queue.active++;
    Object.assign(t, { status: 'running', pct: 0, speed: '', note: '' });
    updateRow(t);
    const payload = {
      id: t.id, format: t.format, kind: t.kind, inputs: t.inputs, resolution: t.resolution,
      settings: t.settings, out: t.out, overwrite: settings.overwrite
    };
    const r = await vr.runTask(payload);
    Object.assign(t, { status: r.status, message: r.message || '', outPath: r.outPath || null, size: r.size || 0, pct: 1, note: '' });
    if (r.status === 'done') queue.doneCount++;
    queue.active--;
    if (tasks.includes(t)) updateRow(t);
    updateStatusBar();
    pump();
  }
  function finishQueue() {
    const stopped = queue.stopping;
    clearInterval(queue.timer);
    const secs = (Date.now() - queue.startedAt) / 1000;
    const doneCount = queue.doneCount;
    queue.running = false;
    updateStatusBar();
    if (stopped) return;
    const failed = tasks.filter((t) => t.status === 'error').length;
    const msg = `แปลงเสร็จ ${doneCount} งาน${failed ? `, ผิดพลาด ${failed} งาน` : ''} (ใช้เวลา ${fmtTime(secs)})`;
    $('sbTime').textContent = '⏱ ' + fmtTime(secs) + ' · เสร็จสิ้น';
    if (settings.sound) vr.beep();
    if (settings.notify) { try { new Notification('Video Resizer', { body: msg }); } catch { /* ignore */ } }
    const after = settings.afterDone;
    if (after === 'open') {
      const last = [...tasks].reverse().find((t) => t.outPath);
      if (settings.outputDir) vr.openPath(settings.outputDir); else if (last) vr.showItem(last.outPath);
    } else if (after === 'quit') {
      setTimeout(() => vr.quit(), 1500);
    } else if (after === 'shutdown') {
      shutdownCountdown();
    }
  }
  vr.onProgress((p) => {
    const t = tasks.find((x) => x.id === p.id);
    if (!t || t.status !== 'running') return;
    t.pct = p.pct; t.speed = p.speed;
    if (p.note !== undefined) { t.note = p.note; updateRow(t); t.note = ''; return; }
    updateRow(t);
  });

  function shutdownCountdown() {
    let n = 30;
    $('sdCount').textContent = n;
    $('sdModal').classList.remove('hidden');
    const iv = setInterval(() => {
      n--;
      $('sdCount').textContent = n;
      if (n <= 0) { clearInterval(iv); vr.shutdown(); }
    }, 1000);
    $('sdCancel').onclick = () => { clearInterval(iv); $('sdModal').classList.add('hidden'); };
  }

  // ---------------- Add-task dialog ----------------
  const add = { format: null, files: [], sel: new Set(), outDir: null, lastSel: null };

  const opt = (v, t, cur) => `<option value="${v}" ${String(v) === String(cur) ? 'selected' : ''}>${t}</option>`;
  const fSel = (key, label, options, cur) => `<label class="field"><span>${label}</span><select data-key="${key}">${options.map(([v, t]) => opt(v, t, cur)).join('')}</select></label>`;
  const fChk = (key, label, cur) => `<label class="check"><input type="checkbox" data-key="${key}" ${cur ? 'checked' : ''}/> ${label}</label>`;
  const fChips = (key, label, options, cur) => `<div class="field"><span>${label}</span><div class="chips">${options.map(([v, t]) => `<label class="chip"><input type="checkbox" data-chip="${key}" value="${v}" ${cur.includes(v) ? 'checked' : ''}/> ${t}</label>`).join('')}</div></div>`;

  const QUALITY = [['high', 'สูง (ไฟล์ใหญ่)'], ['medium', 'มาตรฐาน'], ['small', 'ไฟล์เล็ก']];
  const SPEED = [['fast', 'เร็ว'], ['balanced', 'สมดุล'], ['quality', 'ละเอียด (ช้า)']];
  const ABR = [[96, '96 kbps'], [128, '128 kbps'], [160, '160 kbps'], [192, '192 kbps'], [256, '256 kbps'], [320, '320 kbps']];
  const RES_CHIPS = [[0, 'ขนาดเดิม'], [2160, '4K 2160p'], [1440, '2K 1440p'], [1080, 'Full HD 1080p'], [720, 'HD 720p'], [480, '480p'], [360, '360p']];

  function settingsFor(fk) {
    const f = FORMATS[fk];
    const s = Object.assign({}, DEFAULTS[f.kind], settings.formatSettings[fk] || {});
    if (f.kind === 'video' && (!s.vcodec || !f.vcodecs.includes(s.vcodec))) s.vcodec = f.vcodecs[0];
    return s;
  }

  function renderSettings(fk) {
    const f = FORMATS[fk], s = settingsFor(fk);
    const hwName = (c) => (encoders[c] ? ` (${encoders[c]})` : ' (ไม่พบ จะใช้ CPU)');
    let h = '';
    if (f.kind === 'video') {
      h += fChips('resolutions', 'ความละเอียด (เลือกได้หลายขนาด — 1 ขนาด = 1 ไฟล์)', RES_CHIPS, s.resolutions);
      h += `<div class="row2">${fSel('vcodec', 'ตัวเข้ารหัสวิดีโอ', f.vcodecs.map((c) => [c, CODEC_LABEL[c]]), s.vcodec)}${fSel('quality', 'คุณภาพ', QUALITY, s.quality)}</div>`;
      h += `<div class="row2">${f.vcodecs.some((c) => ['h264', 'hevc', 'vp9'].includes(c)) ? fSel('speed', 'ความเร็วการแปลง', SPEED, s.speed) : ''}
        ${fSel('fps', 'เฟรมเรต (FPS)', [['source', 'เท่าต้นฉบับ'], [24, '24'], [25, '25'], [30, '30'], [50, '50'], [60, '60']], s.fps)}</div>`;
      h += `<div class="row2">${fSel('abitrate', 'บิตเรตเสียง', ABR, s.abitrate)}<div></div></div>`;
      h += fChk('mute', 'ตัดเสียงออก (ไม่มีเสียง)', s.mute);
      if (f.hw) h += fChk('hw', `ใช้การ์ดจอ/ชิปช่วยแปลง${hwName(s.vcodec)}`, s.hw);
      h += fChk('skipUpscale', 'ข้ามไฟล์ที่เล็กกว่าขนาดที่เลือก (ไม่ขยายภาพ)', s.skipUpscale);
    } else if (f.kind === 'gif') {
      h += `<div class="row2">${fSel('width', 'ความกว้าง', [[0, 'ขนาดเดิม'], [720, '720 px'], [480, '480 px'], [360, '360 px'], [240, '240 px']], s.width)}
        ${fSel('fps', 'เฟรมเรต', [[10, '10 fps'], [12, '12 fps'], [15, '15 fps'], [20, '20 fps'], [25, '25 fps']], s.fps)}</div>`;
      h += '<div class="note">💡 แนะนำให้ตัดช่วงสั้น ๆ (ช่อง “ตัดช่วง”) เพราะ GIF ยาวจะมีขนาดไฟล์ใหญ่มาก</div>';
    } else if (f.kind === 'audio') {
      if (f.bitrate) h += fSel('abitrate', 'บิตเรต', ABR, s.abitrate);
      h += `<div class="row2">${fSel('samplerate', 'Sample rate', [['source', 'เท่าต้นฉบับ'], [44100, '44100 Hz'], [48000, '48000 Hz'], [22050, '22050 Hz']], s.samplerate)}
        ${fSel('channels', 'ช่องเสียง', [['source', 'เท่าต้นฉบับ'], [2, 'สเตอริโอ'], [1, 'โมโน']], s.channels)}</div>`;
      h += fChk('normalize', 'ปรับระดับเสียงให้สม่ำเสมอ (Normalize)', s.normalize);
      h += '<div class="note">🎵 เลือกไฟล์วิดีโอได้ด้วย — โปรแกรมจะดึงเฉพาะเสียงออกมา</div>';
    } else if (f.kind === 'image') {
      h += `<div class="row2">${fSel('size', 'ขนาด (ด้านยาว)', [[0, 'ขนาดเดิม'], [3840, '3840 px'], [2560, '2560 px'], [1920, '1920 px'], [1280, '1280 px'], [800, '800 px'], [640, '640 px']], s.size)}
        ${fk === 'png' ? '' : fSel('quality', 'คุณภาพ', QUALITY, s.quality)}</div>`;
    } else if (f.kind === 'joinVideo') {
      h += `<div class="row2">${fSel('resolution', 'ความละเอียดผลลัพธ์', [[2160, '4K 2160p'], [1440, '2K 1440p'], [1080, 'Full HD 1080p'], [720, 'HD 720p'], [480, '480p'], [360, '360p']], s.resolution)}
        ${fSel('vcodec', 'ตัวเข้ารหัส', [['h264', 'H.264'], ['hevc', 'H.265/HEVC']], s.vcodec)}</div>`;
      h += `<div class="row2">${fSel('quality', 'คุณภาพ', QUALITY, s.quality)}${fSel('speed', 'ความเร็ว', SPEED, s.speed)}</div>`;
      h += `<div class="row2">${fSel('fps', 'เฟรมเรต', [[24, '24'], [25, '25'], [30, '30'], [60, '60']], s.fps)}${fSel('abitrate', 'บิตเรตเสียง', ABR, s.abitrate)}</div>`;
      h += fChk('hw', `ใช้การ์ดจอ/ชิปช่วยแปลง${hwName(s.vcodec)}`, s.hw);
      h += '<div class="note">🔗 ไฟล์จะถูกต่อกันตามลำดับในรายการ (ใช้ ▲ ▼ เพื่อจัดลำดับ) ไฟล์ที่ขนาดต่างกันจะถูกปรับให้เท่ากันโดยเติมขอบดำ</div>';
    } else if (f.kind === 'joinAudio') {
      h += `<div class="row2">${fSel('outFormat', 'รูปแบบผลลัพธ์', [['mp3', 'MP3'], ['m4a', 'M4A (AAC)'], ['wav', 'WAV'], ['flac', 'FLAC']], s.outFormat)}
        ${fSel('abitrate', 'บิตเรต', ABR, s.abitrate)}</div>`;
      h += '<div class="note">🔗 ไฟล์จะถูกต่อกันตามลำดับในรายการ (ใช้ ▲ ▼ เพื่อจัดลำดับ)</div>';
    }
    $('addSettings').innerHTML = h;
    $('addSettings').querySelectorAll('input, select').forEach((el) => el.addEventListener('change', () => {
      if (el.dataset.key === 'vcodec') { settings.formatSettings[fk] = readSettings(); renderSettings(fk); }
      updateAddCount();
    }));
  }
  function readSettings() {
    const s = {};
    const root = $('addSettings');
    root.querySelectorAll('[data-key]').forEach((el) => {
      const v = el.type === 'checkbox' ? el.checked : el.value;
      s[el.dataset.key] = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
    });
    const chipKeys = new Set([...root.querySelectorAll('[data-chip]')].map((el) => el.dataset.chip));
    chipKeys.forEach((k) => { s[k] = [...root.querySelectorAll(`[data-chip="${k}"]:checked`)].map((el) => Number(el.value)); });
    return s;
  }

  function openAdd(fk, prefill) {
    const f = FORMATS[fk];
    add.format = fk; add.files = []; add.sel.clear(); add.lastSel = null;
    add.outDir = settings.outputDir;
    $('addIco').style.background = f.color;
    $('addIco').textContent = shortLabel(f);
    $('addTitle').textContent = f.group === 'tools' ? f.label : `แปลงเป็น ${f.label}`;
    $('addDesc').textContent = f.desc + ' · รองรับไฟล์: ' + f.accept.map((a) => ({ video: 'วิดีโอ', audio: 'เสียง', image: 'รูปภาพ' }[a])).join(', ');
    const isJoin = f.kind.startsWith('join');
    $('addUp').classList.toggle('hidden', !isJoin);
    $('addDown').classList.toggle('hidden', !isJoin);
    $('addRecursive').checked = settings.recursive;
    $('addKeepStructure').checked = settings.keepStructure;
    $('addPerRes').checked = settings.perResFolder;
    $('addPerResWrap').classList.toggle('hidden', f.kind !== 'video');
    $('addKeepStructure').parentElement.classList.toggle('hidden', isJoin);
    document.querySelector('.trim-col').classList.toggle('hidden', !['video', 'gif', 'audio'].includes(f.kind));
    document.querySelector(`input[name=outMode][value=${add.outDir ? 'custom' : 'same'}]`).checked = true;
    renderOut();
    renderSettings(fk);
    renderAddList();
    $('addModal').classList.remove('hidden');
    if (prefill && prefill.length) addPaths(prefill);
  }
  function renderOut() {
    const mode = document.querySelector('input[name=outMode]:checked').value;
    $('addOutPath').textContent = mode === 'same' ? 'บันทึกไว้ข้างไฟล์ต้นฉบับ' : (add.outDir || 'ยังไม่ได้เลือก — กด “เลือก...”');
    $('addOutPath').style.opacity = mode === 'same' ? 0.6 : 1;
    $('addOutOpts').classList.toggle('hidden', mode === 'same');
  }
  document.querySelectorAll('input[name=outMode]').forEach((r) => r.addEventListener('change', async () => {
    if (r.value === 'custom' && r.checked && !add.outDir) {
      const p = await vr.openFolder('เลือกโฟลเดอร์ปลายทาง');
      if (p) add.outDir = p; else document.querySelector('input[name=outMode][value=same]').checked = true;
    }
    renderOut();
  }));
  $('addOutPick').onclick = async () => {
    const p = await vr.openFolder('เลือกโฟลเดอร์ปลายทาง');
    if (p) {
      add.outDir = p;
      document.querySelector('input[name=outMode][value=custom]').checked = true;
      renderOut();
    }
  };

  function renderAddList() {
    const f = FORMATS[add.format];
    const showTrim = ['video', 'gif', 'audio'].includes(f.kind);
    $('addList').innerHTML = add.files.map((x, i) => {
      const info = x.info;
      let meta = '...';
      if (info) {
        if (!info.ok) meta = '⚠ อ่านไม่ได้';
        else {
          const parts = [];
          if (info.hasVideo && info.width) parts.push(`${info.width}×${info.height}`);
          if (info.duration && f.kind !== 'image') parts.push(fmtTime(info.duration));
          if (!info.hasVideo && info.hasAudio) parts.push('เสียง');
          meta = parts.join(' · ') || '-';
        }
      }
      return `<tr data-i="${i}" class="${add.sel.has(i) ? 'sel' : ''}">
        <td>${i + 1}</td>
        <td class="fname">${esc(baseName(x.path))}${x.relDir ? `<div class="rel">📁 ${esc(x.relDir)}</div>` : ''}</td>
        <td>${meta}</td>
        <td>${fmtSize(x.size)}</td>
        ${showTrim ? `<td class="trim"><input type="text" data-trim="start" placeholder="00:00:00" value="${x.startText || ''}"/> – <input type="text" data-trim="end" placeholder="จบ" value="${x.endText || ''}"/></td>` : ''}
      </tr>`;
    }).join('');
    $('addHint').classList.toggle('hidden', add.files.length > 0);
    const total = add.files.reduce((a, x) => a + (x.size || 0), 0);
    $('addSummary').textContent = add.files.length ? `${add.files.length} ไฟล์ · ${fmtSize(total)}` : '';
    updateAddCount();
  }
  function updateAddCount() {
    const f = FORMATS[add.format];
    if (!f) return;
    let n = add.files.length;
    if (f.kind === 'video') n *= Math.max(1, (readSettings().resolutions || []).length);
    if (f.kind.startsWith('join')) n = add.files.length >= 2 ? 1 : 0;
    $('addTaskCount').textContent = n ? `จะเพิ่ม ${n} งานลงในรายการ` : '';
  }

  $('addList').addEventListener('click', (e) => {
    if (e.target.tagName === 'INPUT') return;
    const tr = e.target.closest('tr[data-i]');
    if (!tr) return;
    const i = Number(tr.dataset.i);
    if (e.shiftKey && add.lastSel != null) {
      const [lo, hi] = add.lastSel < i ? [add.lastSel, i] : [i, add.lastSel];
      for (let k = lo; k <= hi; k++) add.sel.add(k);
    } else if (e.metaKey || e.ctrlKey) {
      add.sel.has(i) ? add.sel.delete(i) : add.sel.add(i);
    } else { add.sel.clear(); add.sel.add(i); }
    add.lastSel = i;
    $('addList').querySelectorAll('tr').forEach((r) => r.classList.toggle('sel', add.sel.has(Number(r.dataset.i))));
  });
  $('addList').addEventListener('input', (e) => {
    const el = e.target;
    if (!el.dataset.trim) return;
    const i = Number(el.closest('tr').dataset.i);
    add.files[i][el.dataset.trim === 'start' ? 'startText' : 'endText'] = el.value;
  });

  async function addPaths(paths) {
    paths = (paths || []).filter(Boolean);
    if (!paths.length) return;
    const f = FORMATS[add.format];
    const found = await vr.scan(paths, $('addRecursive').checked, f.accept);
    const existing = new Set(add.files.map((x) => x.path));
    const fresh = found.filter((x) => !existing.has(x.path));
    if (!fresh.length) {
      alert(found.length ? 'ไฟล์เหล่านี้อยู่ในรายการแล้ว' : 'ไม่พบไฟล์ที่รองรับสำหรับรูปแบบนี้');
      return;
    }
    fresh.forEach((x) => add.files.push({ ...x, info: null, startText: '', endText: '' }));
    renderAddList();
    // probe in background (4 at a time)
    const q = add.files.filter((x) => !x.info);
    const fmtKey = add.format;
    const worker = async () => {
      while (q.length) {
        const x = q.shift();
        x.info = await vr.probe(x.path);
        if (add.format === fmtKey && !$('addModal').classList.contains('hidden')) {
          const i = add.files.indexOf(x);
          const row = $('addList').querySelector(`tr[data-i="${i}"]`);
          if (row) { const cell = row.children[2]; renderAddCell(cell, x, FORMATS[fmtKey]); }
        }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  }
  function renderAddCell(cell, x, f) {
    const info = x.info;
    if (!info.ok) { cell.textContent = '⚠ อ่านไม่ได้'; return; }
    const parts = [];
    if (info.hasVideo && info.width) parts.push(`${info.width}×${info.height}`);
    if (info.duration && f.kind !== 'image') parts.push(fmtTime(info.duration));
    if (!info.hasVideo && info.hasAudio) parts.push('เสียง');
    cell.textContent = parts.join(' · ') || '-';
  }

  $('addFiles').onclick = async () => addPaths(await vr.openFiles(FORMATS[add.format].accept));
  $('addFolder').onclick = async () => addPaths([await vr.openFolder('เลือกโฟลเดอร์ที่มีไฟล์')]);
  $('addRemove').onclick = () => {
    if (!add.sel.size) return;
    add.files = add.files.filter((_, i) => !add.sel.has(i));
    add.sel.clear();
    renderAddList();
  };
  $('addClear').onclick = () => { add.files = []; add.sel.clear(); renderAddList(); };
  const move = (dir) => {
    if (add.sel.size !== 1) return;
    const i = [...add.sel][0], j = i + dir;
    if (j < 0 || j >= add.files.length) return;
    [add.files[i], add.files[j]] = [add.files[j], add.files[i]];
    add.sel = new Set([j]); add.lastSel = j;
    renderAddList();
  };
  $('addUp').onclick = () => move(-1);
  $('addDown').onclick = () => move(1);

  $('addOk').onclick = () => {
    const fk = add.format, f = FORMATS[fk];
    const s = readSettings();
    if (!add.files.length) return alert('กรุณาเพิ่มไฟล์อย่างน้อย 1 ไฟล์');
    if (f.kind === 'video' && !s.resolutions.length) return alert('กรุณาเลือกความละเอียดอย่างน้อย 1 ขนาด');
    if (f.kind.startsWith('join') && add.files.length < 2) return alert('การรวมไฟล์ต้องมีอย่างน้อย 2 ไฟล์');
    const mode = document.querySelector('input[name=outMode]:checked').value;
    if (mode === 'custom' && !add.outDir) return alert('กรุณาเลือกโฟลเดอร์ปลายทาง');

    // validate trims
    const inputs = [];
    for (const x of add.files) {
      const start = parseTime(x.startText), end = parseTime(x.endText);
      if (isNaN(start) || isNaN(end)) return alert(`รูปแบบเวลาไม่ถูกต้อง: ${baseName(x.path)}\nใช้รูปแบบ ชม:นาที:วินาที เช่น 00:01:30`);
      if (end && end <= start) return alert(`เวลาจบต้องมากกว่าเวลาเริ่ม: ${baseName(x.path)}`);
      inputs.push({ path: x.path, relDir: x.relDir, start, end, size: x.size });
    }

    // remember settings
    settings.formatSettings[fk] = s;
    settings.recursive = $('addRecursive').checked;
    settings.keepStructure = $('addKeepStructure').checked;
    settings.perResFolder = $('addPerRes').checked;
    if (mode === 'custom') settings.outputDir = add.outDir;
    save();

    const out = { dir: mode === 'custom' ? add.outDir : null, keepStructure: settings.keepStructure, perResFolder: settings.perResFolder };
    const base = { format: fk, kind: f.kind, settings: s, out, status: 'pending', pct: 0 };
    if (f.kind.startsWith('join')) {
      tasks.push({ ...base, id: uid++, inputs: inputs.map(({ size, ...r }) => r), srcSize: inputs.reduce((a, x) => a + x.size, 0) });
    } else {
      for (const inp of inputs) {
        const { size, ...rest } = inp;
        const list = f.kind === 'video' ? [...s.resolutions].sort((a, b) => (b || 99999) - (a || 99999)) : [0];
        for (const r of list) tasks.push({ ...base, id: uid++, inputs: [rest], resolution: r, srcSize: size });
      }
    }
    closeModals();
    renderTasks();
    if (queue.running) pump();
  };

  // drag & drop
  function setupDrop(zone, onDrop) {
    zone.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); zone.classList.add('drag'); });
    zone.addEventListener('dragleave', (e) => { if (!zone.contains(e.relatedTarget)) zone.classList.remove('drag'); });
    zone.addEventListener('drop', (e) => {
      e.preventDefault(); e.stopPropagation();
      zone.classList.remove('drag');
      const paths = [...e.dataTransfer.files].map((f) => vr.pathForFile(f)).filter(Boolean);
      onDrop(paths);
    });
  }
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => e.preventDefault());
  setupDrop($('addDrop'), (paths) => addPaths(paths));
  setupDrop($('taskArea'), async (paths) => {
    if (!paths.length) return;
    // Guess a target format from dropped files
    const vids = await vr.scan(paths, true, ['video']);
    if (vids.length) return openAdd('mp4', paths);
    const auds = await vr.scan(paths, true, ['audio']);
    if (auds.length) return openAdd('mp3', paths);
    const imgs = await vr.scan(paths, true, ['image']);
    if (imgs.length) return openAdd('jpg', paths);
    alert('ไม่พบไฟล์วิดีโอ เสียง หรือรูปภาพที่รองรับ');
  });

  // ---------------- Options dialog ----------------
  let optOutTmp = null;
  $('tbOptions').onclick = () => {
    optOutTmp = settings.outputDir;
    $('optOutPath').textContent = optOutTmp || 'โฟลเดอร์เดียวกับต้นฉบับ';
    $('optConcurrency').value = String(settings.concurrency);
    $('optOverwrite').checked = settings.overwrite;
    $('optNotify').checked = settings.notify;
    $('optSound').checked = settings.sound;
    $('optModal').classList.remove('hidden');
  };
  $('optOutPick').onclick = async () => {
    const p = await vr.openFolder('เลือกโฟลเดอร์ปลายทางเริ่มต้น');
    if (p) { optOutTmp = p; $('optOutPath').textContent = p; }
  };
  $('optOutSame').onclick = () => { optOutTmp = null; $('optOutPath').textContent = 'โฟลเดอร์เดียวกับต้นฉบับ'; };
  $('optOk').onclick = () => {
    settings.outputDir = optOutTmp;
    settings.concurrency = Number($('optConcurrency').value);
    settings.overwrite = $('optOverwrite').checked;
    settings.notify = $('optNotify').checked;
    settings.sound = $('optSound').checked;
    save();
    closeModals();
    updateStatusBar();
    if (queue.running) pump();
  };

  function closeModals() {
    document.querySelectorAll('#addModal, #optModal').forEach((m) => m.classList.add('hidden'));
  }
  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModals));

  // ---------------- init ----------------
  (async () => {
    const saved = await vr.loadSettings();
    Object.assign(settings, saved || {});
    settings.formatSettings = settings.formatSettings || {};
    settings.collapsed = settings.collapsed || {};
    $('afterDone').value = settings.afterDone || 'none';
    renderSidebar();
    renderTasks();
    encoders = await vr.encoders();
    const names = [encoders.h264, encoders.hevc].filter(Boolean);
    $('sbHw').innerHTML = names.length ? `<span class="hw-on">⚡ ฮาร์ดแวร์: ${esc(names.join(', '))}</span>` : '🖥 ใช้ CPU แปลงไฟล์';
  })();
})();
