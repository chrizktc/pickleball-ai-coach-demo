// coach.js — KLINKDOM AI 虛擬教練：動作分析與回饋邏輯（純運算，無 DOM，可以喺 Node 測試）
// 使用 MediaPipe Pose 嘅 worldLandmarks（單位：米，原點 = 髖部中心，y 向下，z 越細越近鏡頭）

export const LM = {
  NOSE: 0, L_SH: 11, R_SH: 12, L_EL: 13, R_EL: 14, L_WR: 15, R_WR: 16,
  L_HIP: 23, R_HIP: 24, L_KNEE: 25, R_KNEE: 26, L_ANK: 27, R_ANK: 28,
};

export const DRILLS = {
  ready: {
    id: 'ready', name: '準備姿勢', en: 'Ready Position', type: 'hold',
    desc: '保持運動員準備姿勢：屈膝、雙腳比肩闊、拍頭放胸前。系統會計你保持標準姿勢幾耐。',
  },
  dink: {
    id: 'dink', name: 'Dink 網前放小球', en: 'Dink', type: 'swing',
    desc: '面向鏡頭做 Dink 動作（可以空手模擬）。每一拍都會檢查屈膝、揮拍幅度、擊球點，並模擬發球機「閉環聯動」自動調速。',
  },
  volley: {
    id: 'volley', name: 'Volley 網前截擊', en: 'Volley', type: 'swing',
    desc: '拍頭預備喺胸前，見球短促向前推擊。系統會檢查預備高度、揮拍幅度同擊球點。',
  },
  reaction: {
    id: 'reaction', name: '正反手反應訓練', en: 'Reaction', type: 'reaction',
    desc: '見到／聽到「正手」或「反手」提示就即刻揮拍，量度反應時間同方向準確度。',
  },
};

// 判定門檻（Demo 用，可按教練標準調校）
export const TH = {
  knee: { ready: 158, dink: 150, volley: 160, reaction: 160 }, // 膝角 ≤ 呢個數先算屈膝
  stance: 1.1,        // 雙腳距離 ÷ 肩寬
  lean: 40,           // 上身前傾角度上限
  dinkRange: 1.6,     // 揮拍幅度（肩寬倍數）
  volleyRange: 1.9,
  front: 0.1,         // 擊球點喺髖部前面幾多米
  dinkLow: 0.4,       // 擊球時手腕高度（0 = 肩，1 = 髖）
  volleyReady: 0.6,   // 截擊前拍頭高度
  // 揮拍偵測（手腕相對髖部速度，m/s，已平滑）：start 開始、peak 峰值要過先算一拍、end 結束
  speed: {
    dink: { start: 0.6, peak: 0.9, end: 0.35 },
    volley: { start: 0.9, peak: 1.3, end: 0.5 },
    reaction: { start: 0.8, peak: 1.1, end: 0.45 },
    ready: { start: 0.9, peak: 1.3, end: 0.5 },
  },
};

export const ISSUES = {
  visibility: { label: '未完整入鏡', msg: '請退後少少，令全身連腳掌都入鏡', voice: '請退後少少，全身入鏡', joints: [] },
  knee: { label: '重心過高', msg: '重心再低，屈膝！', voice: '重心再低', joints: [23, 24, 25, 26, 27, 28] },
  stance: { label: '站位太窄', msg: '雙腳再打開，比肩膊闊少少', voice: '雙腳打開啲', joints: [27, 28, 25, 26] },
  paddleLow: { label: '拍頭太低', msg: '拍頭提高，放喺胸前準備', voice: '拍頭提高', joints: ['el', 'wr'] },
  paddleBack: { label: '球拍收得太後', msg: '球拍放前啲，喺身體前面準備', voice: '球拍放前', joints: ['el', 'wr'] },
  lean: { label: '上身過度前傾', msg: '上身唔好彎太多，背部挺直', voice: '背部挺直', joints: [11, 12, 23, 24] },
};
const PRIORITY = ['visibility', 'knee', 'stance', 'paddleLow', 'paddleBack', 'lean'];

export const CHECKS = {
  knee: { ok: '屈膝夠低', bad: '重心過高', tip: '重心再低，屈膝擊球' },
  range: { ok: '揮拍精簡', bad: '揮拍過大', tip: { dink: 'Dink 用肩膊輕推，唔好大揮拍', volley: '截擊要短促推擊，唔好後拉' } },
  front: { ok: '身前擊球', bad: '擊球點偏後', tip: '擊球點放前啲，喺身體前面擊球' },
  low: { ok: '低位輕送', bad: '擊球點太高', tip: 'Dink 喺腰以下位置向上輕送' },
  readyHigh: { ok: '拍頭預備高', bad: '預備拍頭太低', tip: '截擊前拍頭要預備喺胸前' },
  side: { ok: '方向正確', bad: '方向錯誤', tip: '睇清楚提示先出拍' },
};
export function checkTip(key, drill) {
  const t = CHECKS[key]?.tip;
  if (!t) return '';
  return typeof t === 'string' ? t : (t[drill] || Object.values(t)[0]);
}

export const ADVICE = {
  knee: '重心偏高係最常見問題。保持膝頭微曲約 130–150°，臀部向後坐（好似坐落高櫈咁），移動會更快，Dink 亦會更穩定。',
  stance: '雙腳距離建議比肩膊闊約 1.2 倍，腳尖微微向外，重心放喺前腳掌。',
  lean: '上身微微前傾（約 10–30°）就夠。用膝頭降低重心，而唔係彎腰，避免背部受力同影響視線。',
  paddleLow: '準備時拍頭應該放喺胸前，網前快球先夠時間反應。',
  paddleBack: '球拍應該喺身體前面，手肘微曲放鬆，唔好收埋喺身側。',
  range: '網前 Dink 同截擊講求「細動作」：用肩膊帶動、手腕固定，後拉幅度控制喺一個拍面之內。',
  front: '擊球點要喺身體前面，球拍先可以控制角度同方向；遲咗擊球容易令球浮高。',
  low: 'Dink 嘅擊球點通常喺膝頭至腰之間，屈膝落去迎球，向上輕送令球剛好過網落 Kitchen。',
  readyHigh: '截擊前拍頭要預備喺胸前，見球即推，避免臨急由低位抽上。',
  side: '反應訓練重點係「先判斷、後出手」：保持準備姿勢，聽到提示先轉肩出拍。',
};

const MACHINE_FOCUS = {
  knee: '維持低球 · 練屈膝',
  range: '慢速定點 · 練細動作',
  front: '正面來球 · 練身前擊球',
  low: '低弧度短球',
  readyHigh: '中速直線 · 練拍頭預備',
};

// ---------- 幾何工具 ----------
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: (a.z ?? 0) - (b.z ?? 0) });
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: ((a.z ?? 0) + (b.z ?? 0)) / 2 });
const len = (v) => Math.hypot(v.x, v.y, v.z);
export const dist = (a, b) => len(sub(a, b));
export function angle(a, b, c) {
  const v1 = sub(a, b), v2 = sub(c, b);
  const d = (v1.x * v2.x + v1.y * v2.y + v1.z * v2.z) / ((len(v1) * len(v2)) || 1e-9);
  return Math.acos(clamp(d, -1, 1)) * 180 / Math.PI;
}
const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
const median = (a) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function computeFeatures(lm, wl, hand = 'right') {
  const W = wl;
  const need = [11, 12, 23, 24, 25, 26, 27, 28];
  const vis = Math.min(...need.map((i) => lm?.[i]?.visibility ?? 0));
  const P = hand === 'left' ? { sh: 11, el: 13, wr: 15 } : { sh: 12, el: 14, wr: 16 };
  const wristVis = Math.min(lm?.[P.wr]?.visibility ?? 0, lm?.[P.el]?.visibility ?? 0);

  const shM = mid(W[11], W[12]), hipM = mid(W[23], W[24]), ankM = mid(W[27], W[28]);
  const kneeL = angle(W[23], W[25], W[27]);
  const kneeR = angle(W[24], W[26], W[28]);
  const knee = (kneeL + kneeR) / 2;
  const legLen = ((dist(W[23], W[25]) + dist(W[25], W[27])) + (dist(W[24], W[26]) + dist(W[26], W[28]))) / 2 || 1;
  const cog = clamp((ankM.y - hipM.y) / legLen, 0, 1.2); // 1 ≈ 企直
  const shW = dist(W[11], W[12]) || 0.35;
  const stance = dist(W[27], W[28]) / shW;
  const torso = sub(shM, hipM);
  const lean = Math.acos(clamp(-torso.y / (len(torso) || 1), -1, 1)) * 180 / Math.PI;
  const elbow = angle(W[P.sh], W[P.el], W[P.wr]);
  const wr = W[P.wr];
  const torsoH = (hipM.y - shM.y) || 0.5;
  const wristH = (wr.y - shM.y) / torsoH;      // 0 = 肩高，1 = 髖高
  const wristFront = hipM.z - wr.z;           // 正數 = 喺身體前面（近鏡頭）
  const domDir = Math.sign(hand === 'left' ? (W[11].x - W[12].x) : (W[12].x - W[11].x)) || 1;
  const side = (wr.x - shM.x) * domDir / shW; // 正數 = 持拍手同側（正手），負數 = 交叉到反手

  return {
    vis, wristVis, knee, kneeL, kneeR, cog, stance, lean, elbow, wristH, wristFront, side, shW,
    wr: { x: wr.x, y: wr.y, z: wr.z }, paddle: P,
  };
}

// ---------- Coach：逐幀更新，輸出即時回饋同事件 ----------
export class Coach {
  constructor({ drill = 'ready', hand = 'right', sensitivity = 1, rng = Math.random } = {}) {
    this.drill = drill;
    this.hand = hand;
    this.sensitivity = sensitivity;
    this.rng = rng;
    this.reset();
  }

  reset() {
    this.t0 = null; this.lastT = null;
    this.frames = 0; this.poseFrames = 0; this.goodFrames = 0;
    this.hist = []; this.smWr = null; this.speed = 0; this.swing = null; this.lastSwingEnd = -1e9;
    this.shots = []; this.streak = 0; this.bestStreak = 0;
    this.failRun = { key: null, n: 0 }; this.goodRun = 0;
    this.issueSince = {}; this.issueFrameCounts = {}; this.shotIssueCounts = {};
    this.timeline = []; this.bucket = { start: null, good: 0, total: 0 };
    this.machine = {
      speed: 100,
      pattern: this.drill === 'volley' ? '定點 · 中路平抽' : '定點 · 反手低球',
      log: [],
    };
    this.cue = null; this.nextCueAt = null; this.reactions = []; this.reactionCorrect = 0;
    this.misses = 0; this.early = 0;
    this.holdStart = null; this.holdSec = 0; this.bestHold = 0; this.nextMilestone = 3;
    this.lastFeatures = null;
  }

  get thresholds() {
    const s = this.sensitivity || 1;
    const sp = TH.speed[this.drill] || TH.speed.volley;
    return { start: sp.start / s, peak: sp.peak / s, end: sp.end / s };
  }

  noPose(t) {
    if (this.t0 === null) this.t0 = t;
    this.frames++;
    this.swing = null;
    this.holdStart = null; this.holdSec = 0;
    this._bucket(t, false, false);
    const events = [];
    if (this.drill === 'reaction') this._tickReaction(t, events, false);
    this.lastT = t;
    return { features: null, issues: ['visibility'], good: false, badJoints: new Set(), events, speed: 0 };
  }

  update(lm, wl, t) {
    if (this.t0 === null) this.t0 = t;
    this.frames++;
    const events = [];
    const f = computeFeatures(lm, wl, this.hand);
    this.lastFeatures = f;
    const valid = f.vis >= 0.5;

    if (this.drill === 'reaction') this._tickReaction(t, events, valid);

    const raw = valid ? this._postureIssues(f) : ['visibility'];
    const active = [];
    for (const k of PRIORITY) {
      if (raw.includes(k)) {
        if (this.issueSince[k] === undefined) this.issueSince[k] = t;
        if (t - this.issueSince[k] >= (k === 'visibility' ? 300 : 450)) active.push(k);
      } else {
        delete this.issueSince[k];
      }
    }
    const good = valid && active.length === 0;
    if (valid) {
      this.poseFrames++;
      if (good) this.goodFrames++;
      for (const k of active) this.issueFrameCounts[k] = (this.issueFrameCounts[k] || 0) + 1;
    }
    this._bucket(t, good, valid);

    if (this.drill === 'ready') this._tickHold(t, good, events);
    if (valid && this.drill !== 'ready') this._tickSwing(t, f, events);

    this.lastT = t;
    return { features: f, issues: active, good, badJoints: this._badJoints(active, f), events, speed: this.speed };
  }

  _postureIssues(f) {
    const d = this.drill, out = [];
    if (f.knee > TH.knee[d]) out.push('knee');
    if (f.stance < TH.stance) out.push('stance');
    if (f.lean > TH.lean) out.push('lean');
    if ((d === 'ready' || d === 'volley' || d === 'reaction') && f.wristVis >= 0.5 && !this.swing) {
      if (f.wristH > 0.85) out.push('paddleLow');
      else if (f.wristFront < 0.05) out.push('paddleBack');
    }
    return out;
  }

  _badJoints(active, f) {
    const s = new Set();
    for (const k of active) {
      for (const j of ISSUES[k].joints) {
        if (j === 'wr') s.add(f.paddle.wr);
        else if (j === 'el') s.add(f.paddle.el);
        else s.add(j);
      }
    }
    return s;
  }

  _bucket(t, good, valid) {
    const b = this.bucket;
    if (b.start === null) b.start = t;
    if (valid) { b.total++; if (good) b.good++; }
    if (t - b.start >= 1000) {
      this.timeline.push({ t: Math.round((b.start - this.t0) / 1000), score: b.total ? (b.good / b.total) * 100 : null });
      b.start = t; b.good = 0; b.total = 0;
    }
  }

  _tickHold(t, good, events) {
    if (good) {
      if (this.holdStart === null) { this.holdStart = t; this.nextMilestone = 3; }
      this.holdSec = (t - this.holdStart) / 1000;
      this.bestHold = Math.max(this.bestHold, this.holdSec);
      if (this.holdSec >= this.nextMilestone) {
        events.push({ type: 'milestone', sec: this.nextMilestone });
        this.nextMilestone = this.nextMilestone < 5 ? 5 : this.nextMilestone + 5;
      }
    } else {
      this.holdStart = null; this.holdSec = 0;
    }
  }

  _tickReaction(t, events, valid) {
    if (this.nextCueAt === null) this.nextCueAt = t + 2500;
    if (!this.cue && valid && t >= this.nextCueAt && !this.swing) {
      const side = this.rng() < 0.5 ? 'forehand' : 'backhand';
      this.cue = { side, t };
      events.push({ type: 'cue', side });
    }
    if (this.cue && t - this.cue.t > 2500) {
      this.misses++;
      events.push({ type: 'miss', side: this.cue.side });
      this.cue = null;
      this.nextCueAt = t + 1500 + this.rng() * 1500;
    }
  }

  _tickSwing(t, f, events) {
    const a = 0.55;
    this.smWr = this.smWr
      ? { x: this.smWr.x + (f.wr.x - this.smWr.x) * a, y: this.smWr.y + (f.wr.y - this.smWr.y) * a, z: this.smWr.z + (f.wr.z - this.smWr.z) * a }
      : { ...f.wr };
    const prev = this.hist[this.hist.length - 1];
    this.hist.push({ t, p: { ...this.smWr }, f });
    while (this.hist.length && t - this.hist[0].t > 1600) this.hist.shift();

    let sp = 0;
    if (prev) {
      const dt = (t - prev.t) / 1000;
      if (dt > 0 && dt < 0.25) sp = dist(this.smWr, prev.p) / dt;
    }
    this.speed = this.speed * 0.4 + sp * 0.6;

    const th = this.thresholds;
    if (!this.swing) {
      if (this.speed > th.start && t - this.lastSwingEnd > 400 && f.wristVis >= 0.3) {
        this.swing = { tStart: t, peakSpeed: this.speed, peakT: t, peakF: f, peakP: { ...this.smWr }, startZ: (prev ? prev.p.z : this.smWr.z), minZ: this.smWr.z };
      }
    } else {
      const sw = this.swing;
      sw.minZ = Math.min(sw.minZ, this.smWr.z);
      if (this.speed > sw.peakSpeed) { sw.peakSpeed = this.speed; sw.peakT = t; sw.peakF = f; sw.peakP = { ...this.smWr }; }
      if (this.speed < th.end || t - sw.tStart > 700) {
        this.swing = null;
        this.lastSwingEnd = t;
        // 只計向前揮拍（手腕向鏡頭方向推送 ≥ 3cm），收拍回位唔算一拍
        if (sw.peakSpeed >= th.peak && sw.startZ - sw.minZ >= 0.03) this._finalizeSwing(sw, t, events);
      }
    }
  }

  _finalizeSwing(sw, t, events) {
    const d = this.drill, F = sw.peakF;
    const win = this.hist.filter((h) => h.t >= sw.peakT - 600 && h.t <= t);
    let ext = 0;
    for (const h of win) ext = Math.max(ext, dist(h.p, sw.peakP));
    const range = ext / (F.shW || 0.35);
    const pre = this.hist.filter((h) => h.t >= sw.tStart - 500 && h.t < sw.tStart).map((h) => h.f.wristH);
    const preWristH = pre.length ? median(pre) : F.wristH;
    const sideWin = this.hist.filter((h) => h.t >= sw.tStart - 200 && h.t <= sw.peakT).map((h) => h.f.side);
    const minS = sideWin.length ? Math.min(...sideWin) : F.side;
    const maxS = sideWin.length ? Math.max(...sideWin) : F.side;
    const side = minS < -0.05 ? 'backhand' : (maxS > 0.35 ? 'forehand' : 'center');

    const checks = [];
    const add = (key, ok) => checks.push({ key, ok, label: ok ? CHECKS[key].ok : CHECKS[key].bad, tip: checkTip(key, d) });
    let rt = null, want = null;

    if (d === 'reaction') {
      if (!this.cue || sw.tStart < this.cue.t) {
        this.early++;
        events.push({ type: 'early' });
        return;
      }
      want = this.cue.side;
      rt = sw.tStart - this.cue.t;
      this.cue = null;
      this.nextCueAt = t + 1200 + this.rng() * 1800;
      add('side', side === want);
      add('knee', F.knee <= TH.knee[d]);
      this.reactions.push(rt);
      if (side === want) this.reactionCorrect++;
    } else {
      add('knee', F.knee <= TH.knee[d]);
      if (d === 'dink') {
        add('range', range <= TH.dinkRange);
        add('front', F.wristFront >= TH.front);
        add('low', F.wristH >= TH.dinkLow);
      } else if (d === 'volley') {
        add('readyHigh', preWristH <= TH.volleyReady);
        add('range', range <= TH.volleyRange);
        add('front', F.wristFront >= TH.front);
      }
    }

    const ok = checks.every((c) => c.ok);
    const shot = {
      idx: this.shots.length + 1,
      t: (sw.peakT - this.t0) / 1000,
      peakT: sw.peakT,
      speed: sw.peakSpeed, range, knee: F.knee, front: F.wristFront, wristH: F.wristH,
      side, want, rt, checks, ok,
    };
    this.shots.push(shot);
    for (const c of checks) if (!c.ok) this.shotIssueCounts[c.key] = (this.shotIssueCounts[c.key] || 0) + 1;
    if (ok) { this.streak++; this.bestStreak = Math.max(this.bestStreak, this.streak); } else this.streak = 0;

    events.push({ type: 'shot', shot });
    if (d === 'reaction') events.push({ type: 'reaction', rt, correct: side === want, side, want });
    if (d === 'dink' || d === 'volley') this._adaptMachine(shot, events);
  }

  _adaptMachine(shot, events) {
    const m = this.machine;
    if (shot.ok) {
      this.goodRun++;
      this.failRun = { key: null, n: 0 };
      if (this.goodRun >= 5) {
        this.goodRun = 0;
        const before = m.speed;
        m.speed = Math.min(130, m.speed + 10);
        let switched = false;
        if (m.speed >= 110 && m.pattern !== '左右隨機組合球') { m.pattern = '左右隨機組合球'; switched = true; }
        const msg = before === m.speed
          ? '連續 5 球達標！已到最高難度，保持住'
          : `連續 5 球達標 → 發球機加快 10%（${m.speed}%）${switched ? '，切換左右隨機組合球' : ''}`;
        const ev = { type: 'machine', dir: 'up', speed: m.speed, pattern: m.pattern, msg, voice: '連續五球達標，發球機加快百分之十' };
        m.log.unshift({ t: shot.t, msg });
        events.push(ev);
      }
    } else {
      this.goodRun = 0;
      const k = shot.checks.find((c) => !c.ok).key;
      if (this.failRun.key === k) this.failRun.n++;
      else this.failRun = { key: k, n: 1 };
      if (this.failRun.n >= 3) {
        m.speed = Math.max(70, m.speed - 10);
        m.pattern = MACHINE_FOCUS[k] || m.pattern;
        const label = CHECKS[k].bad;
        const msg = `連續 3 球「${label}」→ 發球機減慢 10%（${m.speed}%），改出「${m.pattern}」`;
        m.log.unshift({ t: shot.t, msg });
        events.push({ type: 'machine', dir: 'down', speed: m.speed, pattern: m.pattern, msg, voice: `連續三球${label}，發球機減慢百分之十` });
        this.failRun = { key: null, n: 0 };
      }
    }
  }

  get rhythm() {
    const ts = this.shots.map((s) => s.peakT);
    const iv = [];
    for (let i = 1; i < ts.length; i++) { const d = ts[i] - ts[i - 1]; if (d < 4000) iv.push(d); }
    const recent = iv.slice(-8);
    if (recent.length < 3) return null;
    const m = mean(recent);
    const sd = Math.sqrt(mean(recent.map((v) => (v - m) ** 2)));
    return clamp(100 - (sd / m) * 100, 0, 100);
  }

  summary(now) {
    const end = now ?? this.lastT ?? this.t0 ?? 0;
    const goodShots = this.shots.filter((s) => s.ok).length;
    const rts = this.reactions;
    return {
      drill: this.drill,
      hand: this.hand,
      durationSec: this.t0 === null ? 0 : (end - this.t0) / 1000,
      postureRate: this.poseFrames ? (this.goodFrames / this.poseFrames) * 100 : 0,
      shots: this.shots.length,
      goodShots,
      goodRate: this.shots.length ? (goodShots / this.shots.length) * 100 : 0,
      bestStreak: this.bestStreak,
      avgSpeed: mean(this.shots.map((s) => s.speed)),
      avgKnee: mean(this.shots.map((s) => s.knee)),
      reaction: {
        count: rts.length,
        avg: mean(rts),
        best: rts.length ? Math.min(...rts) : 0,
        correctRate: rts.length ? (this.reactionCorrect / rts.length) * 100 : 0,
        misses: this.misses,
        early: this.early,
      },
      bestHold: this.bestHold,
      rhythm: this.rhythm,
      issueFrameCounts: { ...this.issueFrameCounts },
      shotIssueCounts: { ...this.shotIssueCounts },
      timeline: [...this.timeline],
      machine: { ...this.machine, log: [...this.machine.log] },
    };
  }
}
