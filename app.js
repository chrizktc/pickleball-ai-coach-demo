// app.js — KLINKDOM AI 匹克球虛擬教練 Demo：鏡頭 → MediaPipe Pose → Coach → 即時回饋
import { FilesetResolver, PoseLandmarker } from './vendor/vision_bundle.mjs';
import { Coach, DRILLS, ISSUES, ADVICE, CHECKS, TH, buildMistakeGuide } from './coach.js';

const $ = (s) => document.querySelector(s);
const video = $('#video');
const canvas = $('#canvas');
const ctx = canvas.getContext('2d');

const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

const state = {
  landmarker: null,
  delegate: '',
  modelKind: isMobile ? 'lite' : 'full',
  modelLoading: false,
  running: false,
  inReport: false,
  source: null,
  facingMode: 'user',
  wakeLock: null,
  mirror: true,
  lastVideoTime: -1,
  drill: 'ready',
  hand: 'right',
  sensitivity: 1,
  voice: true,
  beep: true,
  metronome: false,
  bpm: 40,
  coach: null,
  last: null,       // 最近一次 coach 輸出
  lastLm: null,     // 最近一次 2D landmarks
  trail: [],
  fpsTimes: [],
  lastUi: 0,
  lastShot: null,
  thumbs: [],
  frameBuffer: [],
  lastBufT: 0,
  capturedMistakes: [],
};

const bufCanvas = document.createElement('canvas');
const bufCtx = bufCanvas.getContext('2d');

const CONNECTIONS = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [24, 26], [26, 28], [27, 29], [28, 30], [29, 31], [30, 32], [27, 31], [28, 32],
  [15, 17], [15, 19], [16, 18], [16, 20],
];
const BODY_JOINTS = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32];

// ---------------- 模型 ----------------
function setStatus(kind, text) {
  const el = $('#modelStatus');
  el.className = `pill ${kind}`;
  el.querySelector('.txt').textContent = text;
}

async function loadModel(kind) {
  state.modelLoading = true;
  setStatus('loading', `載入 AI 模型中（${kind === 'full' ? '高精度' : '輕量'}）…`);
  try {
    const wasmBase = new URL('./vendor/wasm', location.href).href;
    const fileset = await FilesetResolver.forVisionTasks(wasmBase);
    const opts = (delegate) => ({
      baseOptions: { modelAssetPath: new URL(`./vendor/pose_landmarker_${kind}.task`, location.href).href, delegate },
      runningMode: 'VIDEO',
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
    let lmk;
    try {
      lmk = await PoseLandmarker.createFromOptions(fileset, opts('GPU'));
      state.delegate = 'GPU';
    } catch (e) {
      console.warn('GPU 唔可用，改用 CPU', e);
      lmk = await PoseLandmarker.createFromOptions(fileset, opts('CPU'));
      state.delegate = 'CPU';
    }
    const old = state.landmarker;
    state.landmarker = lmk;
    state.modelKind = kind;
    old?.close?.();
    setStatus('ready', `AI 模型已就緒 · ${kind === 'full' ? '高精度' : '輕量'} · ${state.delegate}`);
    $('#btnCamera').disabled = false;
    $('#btnUpload').disabled = false;
  } catch (e) {
    console.error(e);
    setStatus('error', 'AI 模型載入失敗');
    showStartError(`AI 模型載入失敗：${e?.message || e}。請確認係用 start.bat / server.py 開啟（唔可以直接雙擊 index.html）。`);
  } finally {
    state.modelLoading = false;
  }
}

function showStartError(msg) {
  const n = $('#startNote');
  n.textContent = msg;
  n.classList.add('err');
}

// ---------------- 影像來源 ----------------
function stopSource() {
  const s = video.srcObject;
  if (s && s.getTracks) s.getTracks().forEach((t) => t.stop());
  video.srcObject = null;
  if (video.src && video.src.startsWith('blob:')) URL.revokeObjectURL(video.src);
  video.removeAttribute('src');
}

async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator && !state.wakeLock) {
      state.wakeLock = await navigator.wakeLock.request('screen');
      state.wakeLock.addEventListener('release', () => { state.wakeLock = null; });
    }
  } catch { /* ignore */ }
}

async function startCamera(facing = state.facingMode) {
  unlockAudio();
  if (!navigator.mediaDevices?.getUserMedia) {
    showStartError('呢個瀏覽器／網址唔支援鏡頭。手機開啟必須經 HTTPS 網址，電腦則請經 http://localhost 開啟。');
    return;
  }
  try {
    stopSource();
    const constraints = isMobile
      ? { video: { facingMode: { ideal: facing }, width: { ideal: 720 }, height: { ideal: 1280 } }, audio: false }
      : { video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: { ideal: facing } }, audio: false };
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    video.srcObject = stream;
    video.loop = false;
    state.source = 'camera';
    state.facingMode = facing;
    setMirror(facing === 'user');
    $('#btnFlipCam').classList.remove('hidden');
    await video.play();
    requestWakeLock();
    onSourceReady();
  } catch (e) {
    console.error(e);
    const name = e?.name || '';
    if (name === 'NotAllowedError') showStartError('你拒絕咗鏡頭權限。請喺網址列設定允許使用鏡頭，再試一次。');
    else if (name === 'NotFoundError' || name === 'OverconstrainedError') showStartError('搵唔到可用鏡頭。可以改用「上載影片分析」。');
    else if (name === 'NotReadableError') showStartError('鏡頭被其他程式佔用緊（例如 Zoom / Teams），請先關閉再試。');
    else showStartError(`開啟鏡頭失敗：${e?.message || e}`);
  }
}

async function flipCamera() {
  if (state.source !== 'camera') return;
  const next = state.facingMode === 'user' ? 'environment' : 'user';
  toast(next === 'environment' ? '切換至後置鏡頭…' : '切換至前置鏡頭…');
  await startCamera(next);
}

async function startFile(file) {
  unlockAudio();
  stopSource();
  video.srcObject = null;
  video.src = URL.createObjectURL(file);
  video.loop = true;
  state.source = 'file';
  setMirror(false);
  try {
    await video.play();
    onSourceReady();
  } catch (e) {
    showStartError(`影片播放失敗：${e?.message || e}`);
  }
}

function onSourceReady() {
  $('#startOverlay').classList.add('hidden');
  $('#btnReport').disabled = false;
  resizeCanvas();
  newSession(false);
  if (!state.running) {
    state.running = true;
    requestAnimationFrame(loop);
  }
  speak(`開始${DRILLS[state.drill].name}訓練`, { force: true });
}

function resizeCanvas() {
  if (video.videoWidth && (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight)) {
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    $('#stage').classList.toggle('landscape-video', video.videoWidth > video.videoHeight);
  }
}

function setMirror(on) {
  state.mirror = on;
  $('#tgMirror').checked = on;
}

// ---------------- 訓練 Session ----------------
function newSession(announce = true) {
  state.coach = new Coach({ drill: state.drill, hand: state.hand, sensitivity: state.sensitivity });
  state.last = null;
  state.trail = [];
  state.lastShot = null;
  state.thumbs = [];
  state.frameBuffer = [];
  state.lastBufT = 0;
  state.capturedMistakes = [];
  updateRecChip(false);
  $('#shotLog').innerHTML = '<li class="muted">開始揮拍後，每一拍嘅 AI 判定會喺呢度出現。</li>';
  $('#mLog').innerHTML = '<li class="muted">連續 3 球同一問題會自動減速補弱；連續 5 球達標會加快難度。</li>';
  updateMachine(state.coach.machine);
  updateDrillUi();
  if (announce && state.running) toast(`已切換到「${DRILLS[state.drill].name}」，重新開始計分`);
}

function updateDrillUi() {
  const d = DRILLS[state.drill];
  $('#drillDesc').textContent = d.desc;
  $('#drillChip').textContent = `${d.name} · ${state.hand === 'right' ? '右手' : '左手'}`;
  $('#machinePanel').classList.toggle('hidden', !(state.drill === 'dink' || state.drill === 'volley'));
  $('#holdChip').classList.toggle('hidden', !(state.drill === 'ready' && state.running));
  const labels = {
    ready: ['最長保持', '目前保持', '合格時間', '問題種類'],
    dink: ['擊球數', '好球率', '連續好球', '節奏穩定度'],
    volley: ['擊球數', '好球率', '連續好球', '節奏穩定度'],
    reaction: ['平均反應', '方向準確', '最快反應', '漏接／搶拍'],
  }[state.drill];
  ['#kShotsLabel', '#kGoodLabel', '#kStreakLabel', '#kExtraLabel'].forEach((s, i) => { $(s).textContent = labels[i]; });
  ['#kShots', '#kGood', '#kStreak', '#kExtra'].forEach((s) => { $(s).textContent = '--'; });
  document.querySelector('.metric[data-k="knee"] .m-target').textContent = `目標 ≤ ${TH.knee[state.drill]}°`;
}

// ---------------- 主迴圈 ----------------
function loop() {
  if (!state.running) return;
  requestAnimationFrame(loop);
  if (state.inReport) return;
  if (video.readyState < 2) return;
  resizeCanvas();
  if (video.currentTime === state.lastVideoTime) return;
  state.lastVideoTime = video.currentTime;

  const now = performance.now();
  let res = null;
  if (state.landmarker && !state.modelLoading) {
    try {
      res = state.landmarker.detectForVideo(video, now);
    } catch (e) {
      console.warn(e);
    }
  }
  state.fpsTimes.push(now);
  while (state.fpsTimes.length && now - state.fpsTimes[0] > 1000) state.fpsTimes.shift();

  const coach = state.coach;
  let out;
  if (res?.landmarks?.length && res.worldLandmarks?.length) {
    const lm = res.landmarks[0];
    const wl = res.worldLandmarks[0];
    out = coach.update(lm, wl, now);
    state.lastLm = lm;
    const P = out.features.paddle;
    const w = lm[P.wr];
    if (w && (w.visibility ?? 1) > 0.3) state.trail.push({ x: w.x, y: w.y, t: now });
  } else {
    out = coach.noPose(now);
    state.lastLm = null;
  }
  while (state.trail.length && now - state.trail[0].t > 600) state.trail.shift();
  state.last = out;

  draw(out);
  sampleFrameBuffer(now);
  for (const ev of out.events) handleEvent(ev);
  if (now - state.lastUi > 110) { updateUi(out); state.lastUi = now; }
}

// ---------------- 繪圖 ----------------
const px = (p) => ({ x: (state.mirror ? 1 - p.x : p.x) * canvas.width, y: p.y * canvas.height });

function draw(out) {
  const W = canvas.width, H = canvas.height;
  ctx.save();
  if (state.mirror) { ctx.translate(W, 0); ctx.scale(-1, 1); }
  ctx.drawImage(video, 0, 0, W, H);
  ctx.restore();
  // 輕微暗化，令骨架更清楚
  ctx.fillStyle = 'rgba(2,6,13,0.18)';
  ctx.fillRect(0, 0, W, H);

  const lm = state.lastLm;
  if (!lm) return;
  const bad = out.badJoints || new Set();
  const scale = Math.max(1, W / 1280);
  const ok = (i) => (lm[i]?.visibility ?? 0) > 0.35;

  // 揮拍軌跡
  if (state.trail.length > 1) {
    ctx.lineCap = 'round';
    for (let i = 1; i < state.trail.length; i++) {
      const a = px(state.trail[i - 1]), b = px(state.trail[i]);
      const alpha = i / state.trail.length;
      ctx.strokeStyle = `rgba(250,204,21,${alpha * 0.9})`;
      ctx.lineWidth = (3 + alpha * 7) * scale;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
  }

  // 骨架連線
  ctx.lineCap = 'round';
  for (const [i, j] of CONNECTIONS) {
    if (!ok(i) || !ok(j)) continue;
    const a = px(lm[i]), b = px(lm[j]);
    const isBad = bad.has(i) && bad.has(j);
    ctx.strokeStyle = isBad ? 'rgba(244,63,94,0.95)' : 'rgba(45,212,191,0.9)';
    ctx.lineWidth = (isBad ? 7 : 5) * scale;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  }
  // 關鍵點
  const paddleWr = out.features?.paddle?.wr;
  for (const i of BODY_JOINTS) {
    if (!ok(i)) continue;
    const p = px(lm[i]);
    const isBad = bad.has(i);
    ctx.beginPath();
    ctx.arc(p.x, p.y, (isBad ? 9 : 6) * scale, 0, Math.PI * 2);
    ctx.fillStyle = isBad ? '#f43f5e' : '#ecfeff';
    ctx.fill();
    ctx.lineWidth = 3 * scale;
    ctx.strokeStyle = isBad ? 'rgba(244,63,94,0.35)' : 'rgba(20,184,166,0.9)';
    ctx.stroke();
    if (i === paddleWr) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 16 * scale, 0, Math.PI * 2);
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 3 * scale;
      ctx.stroke();
    }
  }

  // 膝角標籤
  const f = out.features;
  if (f) {
    ctx.font = `800 ${Math.round(20 * scale)}px "JetBrains Mono", Consolas, monospace`;
    ctx.textBaseline = 'middle';
    const kneeTh = TH.knee[state.drill];
    for (const [k, ang] of [[25, f.kneeL], [26, f.kneeR]]) {
      if (!ok(k)) continue;
      const p = px(lm[k]);
      const txt = `${Math.round(ang)}°`;
      const isBad = ang > kneeTh;
      const tw = ctx.measureText(txt).width;
      const bx = p.x + 16 * scale, by = p.y - 14 * scale;
      ctx.fillStyle = isBad ? 'rgba(225,29,72,0.9)' : 'rgba(13,148,136,0.9)';
      roundRect(bx, by, tw + 16 * scale, 28 * scale, 8 * scale);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.fillText(txt, bx + 8 * scale, by + 14 * scale);
    }
    // 重心線（髖部中點）
    if (ok(23) && ok(24)) {
      const a = px(lm[23]), b = px(lm[24]);
      const y = (a.y + b.y) / 2;
      ctx.setLineDash([10 * scale, 10 * scale]);
      ctx.strokeStyle = f.knee > kneeTh ? 'rgba(244,63,94,0.55)' : 'rgba(45,212,191,0.45)';
      ctx.lineWidth = 2 * scale;
      ctx.beginPath(); ctx.moveTo(Math.min(a.x, b.x) - 80 * scale, y); ctx.lineTo(Math.max(a.x, b.x) + 80 * scale, y); ctx.stroke();
      ctx.setLineDash([]);
    }
  }
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// ---------------- 事件處理（即時回饋） ----------------
let flashTimer = null, cueTimer = null, bannerHoldUntil = 0;

function handleEvent(ev) {
  const c = state.coach;
  switch (ev.type) {
    case 'shot': {
      const s = ev.shot;
      state.lastShot = s;
      captureThumb(s);
      addShotLog(s);
      if (state.drill !== 'reaction') {
        const failed = s.checks.filter((x) => !x.ok);
        showFlash(s.ok, s.ok ? `✓ 好球！#${s.idx}` : `✗ ${failed[0].label}`, s.ok ? praise() : failed[0].tip, s.checks);
        if (s.ok) { toneGood(); if (c.streak >= 3 && c.streak % 3 === 0) speak(`連續${c.streak}球好球！`, { force: true }); else speak('好！'); }
        else { toneBad(); speak(failed[0].tip, { force: true }); }
      }
      break;
    }
    case 'reaction': {
      const sideTxt = ev.want === 'forehand' ? '正手' : '反手';
      if (ev.correct) {
        showFlash(true, `✓ ${Math.round(ev.rt)} ms`, `${sideTxt}方向正確${ev.rt < 600 ? '，反應好快！' : ''}`, state.lastShot?.checks || []);
        toneGood();
        speak(ev.rt < 600 ? '好快！' : '好！');
      } else {
        showFlash(false, '✗ 方向錯誤', `提示係「${sideTxt}」，你出咗${ev.side === 'center' ? '中路' : (ev.side === 'forehand' ? '正手' : '反手')}`, state.lastShot?.checks || []);
        toneBad();
        speak(`要出${sideTxt}`, { force: true });
      }
      hideBigCue();
      break;
    }
    case 'cue': {
      const fh = ev.side === 'forehand';
      const el = $('#bigCue');
      el.textContent = fh ? '正手！' : '反手！';
      el.className = `big-cue show ${fh ? 'fh' : 'bh'}`;
      toneCue(fh);
      speak(fh ? '正手' : '反手', { force: true });
      clearTimeout(cueTimer);
      cueTimer = setTimeout(hideBigCue, 2400);
      break;
    }
    case 'miss':
      hideBigCue();
      showFlash(false, '✗ 冇反應', '保持準備姿勢，聽到提示即刻出拍', []);
      toneBad();
      break;
    case 'early':
      setBanner('warn', '⏳ 等提示先出手！');
      bannerHoldUntil = performance.now() + 1200;
      break;
    case 'milestone':
      speak(`好！已經保持${ev.sec}秒`, { force: true });
      toneGood();
      toast(`🏅 保持標準姿勢 ${ev.sec} 秒`);
      break;
    case 'machine':
      updateMachine(state.coach.machine, ev);
      speak(ev.voice, { force: true });
      break;
    case 'mistake':
      captureMistakeClip(ev.mistake);
      break;
    default:
      break;
  }
}

function hideBigCue() {
  const el = $('#bigCue');
  el.classList.remove('show');
}

const PRAISES = ['動作標準，保持呢個節奏', '屈膝夠低，擊球點靚', '好穩陣，繼續', '細動作控制得好'];
function praise() { return PRAISES[Math.floor(Math.random() * PRAISES.length)]; }

function showFlash(ok, title, tip, checks) {
  const el = $('#shotFlash');
  el.className = `shot-flash show ${ok ? 'ok' : 'bad'}`;
  el.innerHTML = `<div class="sf-title">${esc(title)}</div><div class="sf-tip">${esc(tip || '')}</div><div class="cks">${checks.map((c) => `<span class="ck ${c.ok ? '' : 'no'}">${c.ok ? '✓' : '✗'} ${esc(c.label)}</span>`).join('')}</div>`;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function addShotLog(s) {
  const ul = $('#shotLog');
  ul.querySelector('.muted')?.remove();
  const li = document.createElement('li');
  li.className = s.ok ? 'ok' : 'bad';
  let meta = `${s.speed.toFixed(1)} m/s`;
  if (s.rt != null) meta = `${Math.round(s.rt)} ms`;
  li.innerHTML = `<span class="no mono">#${s.idx}</span><span class="res">${s.ok ? '✓' : '✗'}</span><div class="cks">${s.checks.map((c) => `<span class="ck ${c.ok ? '' : 'no'}">${esc(c.label)}</span>`).join('')}</div><span class="meta mono">${meta}</span>`;
  ul.prepend(li);
  while (ul.children.length > 40) ul.lastChild.remove();
}

function updateMachine(m, ev) {
  $('#mSpeed').textContent = m.speed;
  $('#mBar').style.width = `${(m.speed / 130) * 100}%`;
  $('#mPattern').textContent = m.pattern;
  if (ev) {
    const ul = $('#mLog');
    ul.querySelector('.muted')?.remove();
    const li = document.createElement('li');
    li.className = ev.dir;
    li.textContent = `🤖 ${ev.msg}`;
    ul.prepend(li);
    const box = document.querySelector('.machine');
    box.classList.remove('flash'); void box.offsetWidth; box.classList.add('flash');
    toast(`🤖 閉環指令：${ev.msg}`);
  }
}

function captureThumb(s) {
  try {
    const c = document.createElement('canvas');
    c.width = 320; c.height = Math.round(320 * canvas.height / canvas.width);
    c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
    s.thumb = c.toDataURL('image/jpeg', 0.75);
  } catch { /* ignore */ }
}

function snapCanvasFrame(maxDim = 480, quality = 0.72) {
  try {
    const cw = canvas.width || 640, ch = canvas.height || 360;
    const scale = Math.min(1, maxDim / Math.max(cw, ch));
    const w = Math.max(160, Math.round(cw * scale));
    const h = Math.max(120, Math.round(ch * scale));
    if (bufCanvas.width !== w || bufCanvas.height !== h) {
      bufCanvas.width = w; bufCanvas.height = h;
    }
    bufCtx.drawImage(canvas, 0, 0, w, h);
    return bufCanvas.toDataURL('image/jpeg', quality);
  } catch {
    return null;
  }
}

function sampleFrameBuffer(now) {
  if (now - state.lastBufT < 180) return;
  state.lastBufT = now;
  const dataUrl = snapCanvasFrame(480, 0.7);
  if (!dataUrl) return;
  state.frameBuffer.push({ t: now, dataUrl });
  while (state.frameBuffer.length > 14) state.frameBuffer.shift();
}

function updateRecChip(pop = false) {
  const el = $('#recChip');
  if (!el) return;
  const n = state.capturedMistakes.length;
  el.classList.toggle('hidden', n === 0);
  el.textContent = `📸 已記錄 ${n} 個待改善動作`;
  if (pop && n > 0) {
    el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
  }
}

function captureMistakeClip(m) {
  const now = performance.now();
  const fresh = snapCanvasFrame(480, 0.78);
  const clip = state.frameBuffer.slice(-11).map((x) => ({ ...x }));
  if (fresh) {
    if (!clip.length || now - clip[clip.length - 1].t > 60) clip.push({ t: now, dataUrl: fresh });
    else clip[clip.length - 1] = { t: now, dataUrl: fresh };
  }
  if (!clip.length) return;

  // 搵最接近錯誤瞬間（擊球峰值或當前幀）作為定格重點幀
  let keyIdx = clip.length - 1;
  if (m.kind === 'shot' && m.atMs != null) {
    let bestDiff = Infinity;
    clip.forEach((fr, idx) => {
      const diff = Math.abs(fr.t - m.atMs);
      if (diff < bestDiff) { bestDiff = diff; keyIdx = idx; }
    });
  }

  const item = {
    ...m,
    guide: buildMistakeGuide(m),
    frames: clip.map((x) => x.dataUrl),
    keyIdx,
    snapshot: clip[keyIdx].dataUrl,
  };

  // 最多保留 8 段精彩覆盤，優先保留唔同類型問題
  const MAX_CLIPS = 8;
  if (state.capturedMistakes.length >= MAX_CLIPS) {
    const counts = {};
    for (const x of state.capturedMistakes) counts[x.key] = (counts[x.key] || 0) + 1;
    const dropIdx = state.capturedMistakes.findIndex((x) => counts[x.key] > 1);
    state.capturedMistakes.splice(dropIdx >= 0 ? dropIdx : 0, 1);
  }
  state.capturedMistakes.push(item);
  updateRecChip(true);
}

// ---------------- UI 更新 ----------------
let lastPostureSpeak = { key: null, t: 0 };

function setBanner(kind, text) {
  const b = $('#cueBanner');
  b.className = `cue-banner ${kind}`;
  b.querySelector('.cue-icon').textContent = kind === 'good' ? '✓' : kind === 'bad' ? '!' : kind === 'warn' ? '⚠' : '●';
  b.querySelector('.cue-text').textContent = text;
}

function updateUi(out) {
  const now = performance.now();
  const c = state.coach;
  const f = out.features;

  // FPS
  $('#fpsChip').textContent = `${state.fpsTimes.length} fps · ${state.delegate || '--'}`;

  // 橫幅提示 + 語音
  if (now > bannerHoldUntil) {
    if (out.issues.length) {
      const k = out.issues[0];
      setBanner(k === 'visibility' ? 'warn' : 'bad', ISSUES[k].msg);
      const minGap = k === 'visibility' ? 6000 : 4000;
      if (lastPostureSpeak.key !== k || now - lastPostureSpeak.t > minGap) {
        if (speak(ISSUES[k].voice)) lastPostureSpeak = { key: k, t: now };
      }
    } else if (!f) {
      setBanner('warn', '搵唔到人，請企喺鏡頭前面');
    } else {
      const okText = {
        ready: '姿勢標準 ✓ 保持住！',
        dink: '準備好，可以開始 Dink',
        volley: '拍頭預備好，等球截擊',
        reaction: c.cue ? '快！' : '保持準備姿勢，等提示…',
      }[state.drill];
      setBanner('good', okText);
    }
  }

  // 指標卡
  const kneeTh = TH.knee[state.drill];
  if (f) {
    setMetric('knee', `${Math.round(f.knee)}°`, clamp01((180 - f.knee) / 70), f.knee > kneeTh);
    setMetric('cog', `${Math.round(f.cog * 100)}%`, clamp01((1.02 - f.cog) / 0.25), f.knee > kneeTh);
    setMetric('stance', `${f.stance.toFixed(2)}×`, clamp01(f.stance / 2), f.stance < TH.stance);
    setMetric('lean', `${Math.round(f.lean)}°`, clamp01(f.lean / 60), f.lean > TH.lean);
    const pos = f.wristVis < 0.5 ? '睇唔到' : f.wristH < -0.1 ? '肩以上' : f.wristH < 0.55 ? '胸前' : f.wristH < 0.85 ? '腹前' : '腰以下';
    const paddleBad = out.issues.includes('paddleLow') || out.issues.includes('paddleBack');
    setMetric('paddle', `${pos} · 前 ${Math.max(0, Math.round(f.wristFront * 100))}cm`, clamp01(1 - Math.abs(f.wristH - 0.4) / 0.8), paddleBad);
    const sp = state.lastShot ? state.lastShot.speed : out.speed;
    setMetric('speed', `${sp.toFixed(1)} m/s`, clamp01(sp / 4), false);
  }

  // 即時表現
  const sum = c.summary(now);
  const rate = Math.round(sum.postureRate);
  $('#ringVal').textContent = rate;
  const fg = $('#ringFg');
  fg.style.strokeDashoffset = `${326.7 * (1 - rate / 100)}`;
  fg.style.stroke = rate >= 70 ? '#14b8a6' : rate >= 40 ? '#f59e0b' : '#f43f5e';

  if (state.drill === 'ready') {
    $('#kShots').textContent = `${sum.bestHold.toFixed(1)}s`;
    $('#kGood').textContent = `${c.holdSec.toFixed(1)}s`;
    $('#kStreak').textContent = `${Math.round((sum.durationSec * sum.postureRate) / 100)}s`;
    $('#kExtra').textContent = Object.values(sum.issueFrameCounts).length ? Object.keys(sum.issueFrameCounts).length : 0;
    $('#holdVal').textContent = c.holdSec.toFixed(1);
    $('#holdChip').classList.toggle('hidden', false);
  } else if (state.drill === 'reaction') {
    const r = sum.reaction;
    $('#kShots').textContent = r.count ? `${Math.round(r.avg)}` : '--';
    $('#kGood').textContent = r.count ? `${Math.round(r.correctRate)}%` : '--';
    $('#kStreak').textContent = r.count ? `${Math.round(r.best)}` : '--';
    $('#kExtra').textContent = `${r.misses}/${r.early}`;
  } else {
    $('#kShots').textContent = sum.shots;
    $('#kGood').textContent = `${Math.round(sum.goodRate)}%`;
    $('#kStreak').textContent = c.streak;
    $('#kExtra').textContent = sum.rhythm == null ? '--' : `${Math.round(sum.rhythm)}`;
  }
}

function setMetric(k, val, frac, bad) {
  const el = document.querySelector(`.metric[data-k="${k}"]`);
  el.querySelector('.m-val').textContent = val;
  el.querySelector('.m-bar i').style.width = `${Math.round(frac * 100)}%`;
  el.classList.toggle('bad', !!bad);
  el.classList.toggle('good', !bad);
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

// ---------------- 語音 ----------------
let zhVoice = null, lastSpeak = 0;
function pickVoice() {
  if (!('speechSynthesis' in window)) return;
  const vs = speechSynthesis.getVoices();
  zhVoice = vs.find((v) => /zh[-_]HK|yue/i.test(v.lang))
    || vs.find((v) => /Cantonese|粵|Hong Kong/i.test(v.name))
    || vs.find((v) => /zh[-_]TW/i.test(v.lang))
    || vs.find((v) => /^zh/i.test(v.lang))
    || null;
}
if ('speechSynthesis' in window) {
  pickVoice();
  speechSynthesis.onvoiceschanged = pickVoice;
}
function speak(text, { force = false } = {}) {
  if (!state.voice || !('speechSynthesis' in window) || !text) return false;
  const now = performance.now();
  if (!force && (now - lastSpeak < 1800 || speechSynthesis.speaking)) return false;
  if (force) speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  if (zhVoice) { u.voice = zhVoice; u.lang = zhVoice.lang; } else u.lang = 'zh-HK';
  u.rate = 1.12;
  speechSynthesis.speak(u);
  lastSpeak = now;
  return true;
}

// ---------------- 音效 / 節拍器 ----------------
let actx = null;
function unlockAudio() {
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === 'suspended') actx.resume();
  } catch { /* ignore */ }
}
function tone(freq, dur = 0.12, type = 'sine', vol = 0.15, delay = 0) {
  if (!actx) return;
  const t0 = actx.currentTime + delay;
  const o = actx.createOscillator(), g = actx.createGain();
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(vol, t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(actx.destination);
  o.start(t0); o.stop(t0 + dur + 0.02);
}
function toneGood() { if (state.beep) { tone(880, 0.1); tone(1320, 0.14, 'sine', 0.15, 0.09); } }
function toneBad() { if (state.beep) tone(196, 0.22, 'square', 0.06); }
function toneCue(fh) { if (state.beep) tone(fh ? 740 : 520, 0.09, 'triangle', 0.18); }

let metroTimer = null;
function restartMetronome() {
  clearInterval(metroTimer);
  metroTimer = null;
  if (!state.metronome) return;
  unlockAudio();
  metroTimer = setInterval(() => {
    tone(1000, 0.04, 'square', 0.07);
    const d = $('#metroDot');
    d.classList.remove('tick'); void d.offsetWidth; d.classList.add('tick');
  }, 60000 / state.bpm);
}

// ---------------- 報告與 AI 教練動作覆盤 ----------------
const rv = {
  idx: 0,
  frame: 0,
  playing: true,
  slow: true,
  timer: null,
  walkthrough: false,
  walkTimer: null,
  speaking: false,
};

function stopReviewVoice() {
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  clearTimeout(rv.walkTimer);
  rv.walkTimer = null;
  rv.speaking = false;
  const coachEl = $('#rvCoach');
  const spBtn = $('#rvSpeakBtn');
  if (coachEl) coachEl.classList.remove('speaking');
  if (spBtn) { spBtn.classList.remove('speaking'); spBtn.textContent = '🔊 聽 AI 教練講解'; }
}

function stopReviewPlayer() {
  clearInterval(rv.timer);
  rv.timer = null;
  rv.walkthrough = false;
  stopReviewVoice();
  const wk = $('#rvWalkBtn');
  if (wk) { wk.classList.remove('active'); wk.textContent = '▶ 自動逐個播放兼語音講解'; }
}

function closeReport() {
  stopReviewPlayer();
  state.inReport = false;
  $('#reportModal').classList.add('hidden');
}

function speakReview(text, onDone) {
  stopReviewVoice();
  const coachEl = $('#rvCoach');
  const spBtn = $('#rvSpeakBtn');
  if (!('speechSynthesis' in window) || !text) {
    if (onDone) rv.walkTimer = setTimeout(onDone, 4500);
    return;
  }
  rv.speaking = true;
  if (coachEl) coachEl.classList.add('speaking');
  if (spBtn) { spBtn.classList.add('speaking'); spBtn.textContent = '⏹ 停止講解'; }

  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(rv.walkTimer);
    rv.speaking = false;
    if (coachEl) coachEl.classList.remove('speaking');
    if (spBtn) { spBtn.classList.remove('speaking'); spBtn.textContent = '🔊 聽 AI 教練講解'; }
    if (onDone) onDone();
  };

  const u = new SpeechSynthesisUtterance(text);
  if (zhVoice) { u.voice = zhVoice; u.lang = zhVoice.lang; } else u.lang = 'zh-HK';
  u.rate = 1.05;
  u.onend = finish;
  u.onerror = finish;
  speechSynthesis.speak(u);
  // 防止部分手機瀏覽器唔觸發 onend
  rv.walkTimer = setTimeout(finish, Math.max(7000, text.length * 260));
}

function initReviewPlayer(mistakes) {
  if (!mistakes.length) return;
  rv.idx = 0;
  rv.playing = true;
  rv.slow = true;
  rv.walkthrough = false;

  const renderFrame = () => {
    const m = mistakes[rv.idx];
    if (!m) return;
    const img = $('#rvImg');
    const scrub = $('#rvScrub');
    const fidx = $('#rvFidx');
    const modeTag = $('#rvModeTag');
    if (img) img.src = m.frames[rv.frame] || m.snapshot;
    if (scrub) { scrub.max = Math.max(0, m.frames.length - 1); scrub.value = rv.frame; }
    if (fidx) fidx.textContent = `${rv.frame + 1} / ${m.frames.length}`;
    if (modeTag) {
      if (!rv.playing && rv.frame === m.keyIdx) modeTag.textContent = '🎯 定格問題瞬間';
      else modeTag.textContent = rv.playing ? (rv.slow ? '慢動作 0.5× 重播' : '原速 1× 重播') : '已暫停';
    }
  };

  const startLoop = () => {
    clearInterval(rv.timer);
    if (!rv.playing) { renderFrame(); return; }
    const m = mistakes[rv.idx];
    if (!m || m.frames.length <= 1) { renderFrame(); return; }
    const stepMs = rv.slow ? 340 : 180;
    rv.timer = setInterval(() => {
      const cur = mistakes[rv.idx];
      if (!cur) return;
      rv.frame = (rv.frame + 1) % cur.frames.length;
      renderFrame();
    }, stepMs);
    renderFrame();
  };

  const selectMistake = (idx, { autoSpeak = false } = {}) => {
    rv.idx = Math.max(0, Math.min(mistakes.length - 1, idx));
    const m = mistakes[rv.idx];
    const g = m.guide;
    rv.frame = 0;
    rv.playing = m.frames.length > 1;

    $('#rvTag').textContent = `#${rv.idx + 1} · ${g.badge}`;
    $('#rvBad').textContent = `❌ ${g.actual}`;
    $('#rvOk').textContent = `✓ ${g.target}`;
    $('#rvTitle').textContent = g.title;
    $('#rvWrong').textContent = g.whatWrong;
    $('#rvWhy').textContent = g.whyMatters;
    $('#rvFix').innerHTML = g.howToFix.map((x) => `<li>${esc(x)}</li>`).join('');
    $('#rvCount').textContent = `第 ${rv.idx + 1} / ${mistakes.length} 個待改善動作`;
    $('#rvPrev').disabled = rv.idx === 0;
    $('#rvNext').disabled = rv.idx === mistakes.length - 1;
    $('#rvPlayBtn').textContent = rv.playing ? '⏸ 暫停' : '▶ 播放';
    $('#rvSpeedBtn').textContent = rv.slow ? '🐢 0.5×' : '⚡ 1×';
    $('#rvSpeedBtn').classList.toggle('on', rv.slow);

    document.querySelectorAll('.rv-item').forEach((el, i) => {
      el.classList.toggle('active', i === rv.idx);
      if (i === rv.idx) el.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
    });

    startLoop();
    if (autoSpeak) {
      speakReview(g.voiceScript, () => {
        if (!rv.walkthrough) return;
        if (rv.idx + 1 < mistakes.length) {
          rv.walkTimer = setTimeout(() => {
            if (rv.walkthrough) selectMistake(rv.idx + 1, { autoSpeak: true });
          }, 900);
        } else {
          rv.walkthrough = false;
          const wk = $('#rvWalkBtn');
          if (wk) { wk.classList.remove('active'); wk.textContent = '▶ 自動逐個播放兼語音講解'; }
          toast('🎉 AI 教練已完成全部動作覆盤！');
        }
      });
    }
  };

  $('#rvPlayBtn').onclick = () => {
    rv.playing = !rv.playing;
    $('#rvPlayBtn').textContent = rv.playing ? '⏸ 暫停' : '▶ 播放';
    startLoop();
  };
  $('#rvSpeedBtn').onclick = () => {
    rv.slow = !rv.slow;
    $('#rvSpeedBtn').textContent = rv.slow ? '🐢 0.5×' : '⚡ 1×';
    $('#rvSpeedBtn').classList.toggle('on', rv.slow);
    startLoop();
  };
  $('#rvKeyBtn').onclick = () => {
    const m = mistakes[rv.idx];
    rv.playing = false;
    rv.frame = m.keyIdx;
    $('#rvPlayBtn').textContent = '▶ 播放';
    startLoop();
  };
  $('#rvScrub').oninput = (e) => {
    rv.playing = false;
    rv.frame = parseInt(e.target.value, 10) || 0;
    $('#rvPlayBtn').textContent = '▶ 播放';
    startLoop();
  };
  $('#rvSpeakBtn').onclick = () => {
    if (rv.speaking) {
      rv.walkthrough = false;
      const wk = $('#rvWalkBtn');
      if (wk) { wk.classList.remove('active'); wk.textContent = '▶ 自動逐個播放兼語音講解'; }
      stopReviewVoice();
    } else {
      speakReview(mistakes[rv.idx].guide.voiceScript);
    }
  };
  $('#rvWalkBtn').onclick = () => {
    const wk = $('#rvWalkBtn');
    if (rv.walkthrough) {
      rv.walkthrough = false;
      stopReviewVoice();
      wk.classList.remove('active');
      wk.textContent = '▶ 自動逐個播放兼語音講解';
    } else {
      rv.walkthrough = true;
      wk.classList.add('active');
      wk.textContent = '⏹ 停止自動覆盤';
      selectMistake(rv.idx, { autoSpeak: true });
    }
  };
  $('#rvPrev').onclick = () => {
    rv.walkthrough = false;
    stopReviewVoice();
    $('#rvWalkBtn').classList.remove('active');
    $('#rvWalkBtn').textContent = '▶ 自動逐個播放兼語音講解';
    selectMistake(rv.idx - 1);
  };
  $('#rvNext').onclick = () => {
    rv.walkthrough = false;
    stopReviewVoice();
    $('#rvWalkBtn').classList.remove('active');
    $('#rvWalkBtn').textContent = '▶ 自動逐個播放兼語音講解';
    selectMistake(rv.idx + 1);
  };
  document.querySelectorAll('.rv-item').forEach((btn, i) => {
    btn.onclick = () => {
      rv.walkthrough = false;
      stopReviewVoice();
      $('#rvWalkBtn').classList.remove('active');
      $('#rvWalkBtn').textContent = '▶ 自動逐個播放兼語音講解';
      selectMistake(i);
    };
  });

  selectMistake(0);
}

function openReport() {
  if (!state.coach) return;
  state.inReport = true;
  stopReviewPlayer();
  const now = performance.now();
  const s = state.coach.summary(now);
  const shots = state.coach.shots;
  const mistakes = state.capturedMistakes;
  const d = DRILLS[s.drill];
  const mins = Math.floor(s.durationSec / 60), secs = Math.round(s.durationSec % 60);
  const dt = new Date();

  // 綜合評級
  let score = s.postureRate;
  if (d.type === 'swing' && s.shots) score = s.postureRate * 0.4 + s.goodRate * 0.6;
  if (d.type === 'reaction' && s.reaction.count) score = s.reaction.correctRate * 0.6 + Math.max(0, Math.min(100, (1200 - s.reaction.avg) / 7)) * 0.4;
  const grade = score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 50 ? 'C' : 'D';

  const kpis = [];
  kpis.push([`${Math.round(s.postureRate)}%`, '姿勢合格率']);
  if (d.type === 'hold') {
    kpis.push([`${s.bestHold.toFixed(1)}s`, '最長保持標準姿勢']);
    kpis.push([`${Math.round((s.durationSec * s.postureRate) / 100)}s`, '合格時間']);
    kpis.push([`${mins}:${String(secs).padStart(2, '0')}`, '訓練時間']);
  } else if (d.type === 'reaction') {
    kpis.push([s.reaction.count ? `${Math.round(s.reaction.avg)}ms` : '--', '平均反應時間']);
    kpis.push([s.reaction.count ? `${Math.round(s.reaction.correctRate)}%` : '--', '方向準確率']);
    kpis.push([`${s.reaction.misses} / ${s.reaction.early}`, '漏接 / 搶拍']);
  } else {
    kpis.push([`${s.shots}`, '擊球數']);
    kpis.push([`${Math.round(s.goodRate)}%`, '好球率']);
    kpis.push([`${s.bestStreak}`, '最長連續好球']);
  }

  // 問題排行
  const counts = {};
  for (const [k, v] of Object.entries(s.issueFrameCounts)) counts[k] = { label: ISSUES[k].label, n: v, unit: 'frame' };
  for (const [k, v] of Object.entries(s.shotIssueCounts)) counts[`shot_${k}`] = { label: `${CHECKS[k].bad}（擊球）`, n: v, unit: 'shot', key: k };
  const totalFrames = Math.max(1, state.coach.poseFrames);
  const totalShots = Math.max(1, s.shots);
  const issueRows = Object.entries(counts)
    .map(([k, v]) => ({ k, key: v.key || k, label: v.label, pct: v.unit === 'frame' ? (v.n / totalFrames) * 100 : (v.n / totalShots) * 100, n: v.n, unit: v.unit }))
    .filter((r) => r.k !== 'visibility')
    .sort((a, b) => b.pct - a.pct)
    .slice(0, 5);

  const top = issueRows[0];
  const adviceHtml = top
    ? `<h4>🎯 AI 教練建議：優先改善「${esc(top.label.replace('（擊球）', ''))}」</h4><p>${esc(ADVICE[top.key] || '')}</p>${issueRows[1] ? `<p><b>其次：</b>${esc(ADVICE[issueRows[1].key] || '')}</p>` : ''}<p class="muted">建議將呢份報告交俾駐場教練，安排針對性跟進課堂。</p>`
    : '<h4>🎉 表現優秀</h4><p>今次訓練冇明顯重複問題，可以提高難度（例如加快節拍器或者轉做截擊／反應訓練）。</p>';

  const reviewHtml = mistakes.length
    ? `
      <div class="rv-head">
        <div class="rp-sec">🎬 AI 教練動作覆盤與糾正講解（已記錄 ${mistakes.length} 個待改善動作）</div>
        <button class="rv-walk" id="rvWalkBtn">▶ 自動逐個播放兼語音講解</button>
      </div>
      <div class="rv-box">
        <div class="rv-main">
          <div class="rv-player">
            <div class="rv-screen">
              <img id="rvImg" alt="錯誤動作重播" />
              <span class="rv-tag" id="rvTag"></span>
              <span class="rv-mode-tag" id="rvModeTag">慢動作 0.5× 重播</span>
            </div>
            <div class="rv-compare">
              <span class="rv-pill-bad" id="rvBad"></span>
              <span class="rv-pill-ok" id="rvOk"></span>
            </div>
            <div class="rv-ctrls">
              <button class="rv-btn" id="rvPlayBtn">⏸ 暫停</button>
              <button class="rv-btn on" id="rvSpeedBtn">🐢 0.5×</button>
              <button class="rv-btn" id="rvKeyBtn">🎯 定格問題幀</button>
              <input class="rv-scrub" id="rvScrub" type="range" min="0" max="0" value="0" />
              <span class="rv-fidx mono" id="rvFidx">1 / 1</span>
            </div>
          </div>
          <div class="rv-coach" id="rvCoach">
            <div class="rv-coach-hd">
              <div class="rv-avatar-wrap">
                <div class="rv-avatar" aria-hidden="true">🤖</div>
                <div>
                  <div class="rv-sub">KLINKDOM AI 虛擬教練講解 <span class="rv-eq"><i></i><i></i><i></i><i></i></span></div>
                  <h3 class="rv-title" id="rvTitle"></h3>
                </div>
              </div>
              <button class="rv-speak" id="rvSpeakBtn">🔊 聽 AI 教練講解</button>
            </div>
            <div class="rv-blk bad"><b class="lbl">❌ 邊度唔正確</b><span id="rvWrong"></span></div>
            <div class="rv-blk warn"><b class="lbl">⚠️ 實戰點解會輸分</b><span id="rvWhy"></span></div>
            <div class="rv-blk fix"><b class="lbl">✅ AI 教練教你點樣糾正</b><ol id="rvFix"></ol></div>
            <div class="rv-nav">
              <button class="rv-nbtn" id="rvPrev">◀ 上一個</button>
              <span id="rvCount"></span>
              <button class="rv-nbtn" id="rvNext">下一個 ▶</button>
            </div>
          </div>
        </div>
        <div class="rv-strip">
          ${mistakes.map((m, i) => `
            <button class="rv-item ${i === 0 ? 'active' : ''}" type="button">
              <img src="${m.snapshot}" alt="動作 ${i + 1}" />
              <div class="ri-t">#${i + 1} ${esc(m.guide.title)}</div>
              <div class="ri-s">${esc(m.guide.badge)}</div>
            </button>`).join('')}
        </div>
      </div>`
    : `<div class="rp-sec">🎬 AI 教練動作覆盤</div><div class="rv-perfect">🎉 今節訓練未記錄到明顯錯誤動作或走樣姿勢！做得非常好，可以嘗試提高難度或轉練 Dink／截擊。</div>`;

  const goodThumbs = shots.filter((x) => x.ok && x.thumb).slice(-3);
  const badThumbs = shots.filter((x) => !x.ok && x.thumb).slice(-3);
  const thumbs = [...goodThumbs, ...badThumbs];

  $('#report').innerHTML = `
    <div class="rp-head">
      <div>
        <div class="eyebrow" style="color:#5eead4">KLINKDOM · AI 個人訓練報告</div>
        <h2>${esc(d.name)} <span style="font-weight:500;font-size:16px;color:#a7c4c8">${esc(d.en)}</span></h2>
        <div class="sub">${dt.toLocaleDateString('zh-HK')} ${dt.toLocaleTimeString('zh-HK', { hour: '2-digit', minute: '2-digit' })} · 訓練時間 ${mins} 分 ${secs} 秒 · ${s.hand === 'right' ? '右手' : '左手'}持拍</div>
      </div>
      <div class="rp-badge"><div class="grade">${grade}</div><small>綜合評級 ${Math.round(score)} 分</small></div>
    </div>
    <div class="rp-body">
      <div class="rp-kpis">${kpis.map(([v, l]) => `<div class="rp-kpi"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('')}</div>
      ${reviewHtml}
      <div class="rp-grid">
        <div>
          <div class="rp-sec">姿勢合格率走勢（每秒）</div>
          <div class="rp-card"><canvas id="rpChart" width="900" height="360"></canvas></div>
        </div>
        <div>
          <div class="rp-sec">主要弱點分析</div>
          <div class="rp-card">${issueRows.length ? `<ul class="bars">${issueRows.map((r) => `<li><div class="bl"><span>${esc(r.label)}</span><b>${Math.round(r.pct)}%</b></div><div class="bt"><i style="width:${Math.min(100, r.pct)}%"></i></div></li>`).join('')}</ul>` : '<p class="empty">未偵測到重複問題 👍</p>'}</div>
        </div>
      </div>
      <div class="rp-sec">整體訓練總結</div>
      <div class="advice">${adviceHtml}</div>
      ${thumbs.length ? `<div class="rp-sec">擊球瞬間紀錄</div><div class="thumbs">${thumbs.map((x) => `<div class="thumb ${x.ok ? 'ok' : 'bad'}"><img src="${x.thumb}" alt="第 ${x.idx} 拍"/><span>#${x.idx} ${x.ok ? '✓ 好球' : `✗ ${esc(x.checks.find((c) => !c.ok)?.label || '')}`}</span></div>`).join('')}</div>` : ''}
      ${s.machine.log.length && (s.drill === 'dink' || s.drill === 'volley') ? `<div class="rp-sec">智能發球機閉環紀錄</div><ol class="rp-mlog">${[...s.machine.log].reverse().map((m) => `<li>${esc(m.msg)}</li>`).join('')}</ol>` : ''}
    </div>
    <div class="rp-actions">
      <button class="btn" id="rpJson">下載數據 (JSON)</button>
      <button class="btn" id="rpPrint">列印 / 存成 PDF</button>
      <button class="btn" id="rpRestart">重新開始</button>
      <button class="btn primary" id="rpClose">繼續訓練</button>
    </div>`;
  $('#reportModal').classList.remove('hidden');
  drawChart($('#rpChart'), s.timeline);
  initReviewPlayer(mistakes);

  $('#rpClose').onclick = closeReport;
  $('#rpRestart').onclick = () => { closeReport(); newSession(); };
  $('#rpPrint').onclick = () => window.print();
  $('#rpJson').onclick = () => {
    const data = {
      ...s,
      generatedAt: dt.toISOString(),
      shots: shots.map(({ thumb, ...rest }) => rest),
      mistakes: mistakes.map(({ frames, snapshot, ...rest }) => rest),
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `klinkdom-ai-coach-${s.drill}-${dt.toISOString().slice(0, 19).replace(/[:T]/g, '')}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
}

function drawChart(cv, tl) {
  const g = cv.getContext('2d');
  const W = cv.width, H = cv.height, pad = { l: 50, r: 16, t: 16, b: 34 };
  g.clearRect(0, 0, W, H);
  g.font = '20px "Noto Sans TC", sans-serif';
  g.fillStyle = '#94a3b8';
  g.strokeStyle = '#e2e8f0';
  g.lineWidth = 1;
  for (const v of [0, 50, 100]) {
    const y = pad.t + (H - pad.t - pad.b) * (1 - v / 100);
    g.beginPath(); g.moveTo(pad.l, y); g.lineTo(W - pad.r, y); g.stroke();
    g.fillText(`${v}%`, 4, y + 6);
  }
  const pts = tl.filter((p) => p.score != null);
  if (pts.length < 2) {
    g.fillText('訓練時間太短，未有足夠數據', pad.l + 20, H / 2);
    return;
  }
  const tMax = Math.max(...pts.map((p) => p.t), 1);
  const X = (t) => pad.l + (W - pad.l - pad.r) * (t / tMax);
  const Y = (v) => pad.t + (H - pad.t - pad.b) * (1 - v / 100);
  // 平滑（3 點移動平均）
  const sm = pts.map((p, i) => ({ t: p.t, v: (pts[Math.max(0, i - 1)].score + p.score + pts[Math.min(pts.length - 1, i + 1)].score) / 3 }));
  const grad = g.createLinearGradient(0, pad.t, 0, H - pad.b);
  grad.addColorStop(0, 'rgba(20,184,166,0.35)');
  grad.addColorStop(1, 'rgba(20,184,166,0)');
  g.beginPath();
  g.moveTo(X(sm[0].t), Y(0));
  sm.forEach((p) => g.lineTo(X(p.t), Y(p.v)));
  g.lineTo(X(sm[sm.length - 1].t), Y(0));
  g.closePath();
  g.fillStyle = grad; g.fill();
  g.beginPath();
  sm.forEach((p, i) => (i ? g.lineTo(X(p.t), Y(p.v)) : g.moveTo(X(p.t), Y(p.v))));
  g.strokeStyle = '#0d9488'; g.lineWidth = 4; g.lineJoin = 'round'; g.stroke();
  g.fillStyle = '#94a3b8';
  g.fillText('0s', pad.l, H - 8);
  const endLabel = `${tMax}s`;
  g.fillText(endLabel, W - pad.r - g.measureText(endLabel).width, H - 8);
}

// ---------------- 控制項 ----------------
function bindSeg(id, attr, onPick) {
  const seg = $(id);
  seg.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    seg.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
    onPick(b.dataset[attr]);
  });
}

bindSeg('#drillSeg', 'drill', (v) => { state.drill = v; hideBigCue(); newSession(); });
bindSeg('#handSeg', 'hand', (v) => { state.hand = v; newSession(); });
bindSeg('#modelSeg', 'model', (v) => { if (v !== state.modelKind && !state.modelLoading) loadModel(v); });

$('#sens').addEventListener('input', (e) => { state.sensitivity = parseFloat(e.target.value); if (state.coach) state.coach.sensitivity = state.sensitivity; });
$('#tgVoice').addEventListener('change', (e) => { state.voice = e.target.checked; if (!state.voice) speechSynthesis?.cancel(); });
$('#tgBeep').addEventListener('change', (e) => { state.beep = e.target.checked; });
$('#tgMirror').addEventListener('change', (e) => { state.mirror = e.target.checked; state.trail = []; });
$('#tgMetro').addEventListener('change', (e) => { state.metronome = e.target.checked; restartMetronome(); });
$('#bpm').addEventListener('input', (e) => { state.bpm = parseInt(e.target.value, 10); $('#bpmVal').textContent = state.bpm; if (state.metronome) restartMetronome(); });

$('#btnCamera').addEventListener('click', () => startCamera(state.facingMode));
$('#btnFlipCam').addEventListener('click', flipCamera);
$('#btnUpload').addEventListener('click', () => $('#fileInput').click());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.running && state.source === 'camera') requestWakeLock();
});
$('#fileInput').addEventListener('change', (e) => { const f = e.target.files?.[0]; if (f) startFile(f); e.target.value = ''; });
$('#btnReport').addEventListener('click', openReport);
$('#reportModal').addEventListener('click', (e) => { if (e.target === $('#reportModal')) closeReport(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeReport(); });

// 初始化
updateDrillUi();
updateMachine({ speed: 100, pattern: '定點 · 反手低球' });
if (isMobile) {
  $('#modelSeg').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.model === 'lite'));
}
if (!window.isSecureContext) {
  showStartError('⚠️ 請經 HTTPS 網址或 http://localhost:8080 開啟，否則瀏覽器唔俾用鏡頭。');
}
loadModel(state.modelKind);

// 方便除錯
window.__coachDemo = state;
