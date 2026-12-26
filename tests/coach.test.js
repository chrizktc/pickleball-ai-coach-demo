// 用合成骨架數據測試 coach.js 嘅判定邏輯（node tests/coach.test.js）
import assert from 'node:assert/strict';
import { Coach, computeFeatures, buildMistakeGuide } from '../coach.js';

function pose({ bent = true, stanceW = 0.5, wrist = { x: -0.15, y: -0.2, z: -0.3 }, vis = 0.99 } = {}) {
  const W = Array.from({ length: 33 }, () => ({ x: 0, y: -0.6, z: 0 }));
  W[11] = { x: 0.19, y: -0.5, z: 0 }; W[12] = { x: -0.19, y: -0.5, z: 0 };
  W[13] = { x: 0.25, y: -0.25, z: -0.05 }; W[15] = { x: 0.22, y: -0.05, z: -0.15 };
  W[14] = { x: -0.25, y: -0.25, z: -0.1 }; W[16] = { ...wrist };
  W[23] = { x: 0.12, y: 0, z: 0 }; W[24] = { x: -0.12, y: 0, z: 0 };
  const h = stanceW / 2;
  if (bent) {
    W[25] = { x: h * 0.9, y: 0.4, z: -0.15 }; W[26] = { x: -h * 0.9, y: 0.4, z: -0.15 };
    W[27] = { x: h, y: 0.78, z: 0 }; W[28] = { x: -h, y: 0.78, z: 0 };
  } else {
    W[25] = { x: h * 0.9, y: 0.45, z: 0 }; W[26] = { x: -h * 0.9, y: 0.45, z: 0 };
    W[27] = { x: h, y: 0.9, z: 0 }; W[28] = { x: -h, y: 0.9, z: 0 };
  }
  const lm = W.map(() => ({ x: 0.5, y: 0.5, z: 0, visibility: vis }));
  return { lm, wl: W };
}

const FPS = 30, DT = 1000 / FPS;
const lerp = (a, b, k) => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k });

function run(coach, frames, t0 = 0) {
  const events = [];
  let t = t0, last;
  for (const fr of frames) {
    const { lm, wl } = pose(fr);
    last = coach.update(lm, wl, t);
    events.push(...last.events.map((e) => ({ ...e, t })));
    t += DT;
  }
  return { events, last, t };
}

function hold(n, opts) { return Array.from({ length: n }, () => ({ ...opts })); }
function swingFrames({ rest, back, fwd, bent = true, restN = 15, holdN = 12 }) {
  const fr = [...hold(restN, { bent, wrist: rest })];
  for (let i = 1; i <= 5; i++) fr.push({ bent, wrist: lerp(rest, back, i / 5) });
  for (let i = 1; i <= 5; i++) fr.push({ bent, wrist: lerp(back, fwd, i / 5) });
  fr.push(...hold(holdN, { bent, wrist: fwd }));
  for (let i = 1; i <= 6; i++) fr.push({ bent, wrist: lerp(fwd, rest, i / 6) });
  return fr;
}

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`  ✓ ${name}`); };

console.log('coach.js tests');

test('features: 屈膝姿勢膝角約 138°、站位 1.3× 肩寬', () => {
  const { lm, wl } = pose();
  const f = computeFeatures(lm, wl, 'right');
  assert.ok(f.knee > 130 && f.knee < 145, `knee=${f.knee}`);
  assert.ok(Math.abs(f.stance - 0.5 / 0.38) < 0.01);
  assert.ok(f.lean < 1);
  assert.ok(f.wristFront > 0.29);
  const s = computeFeatures(...Object.values(pose({ bent: false })), 'right');
  assert.ok(s.knee > 165, `straight knee=${s.knee}`);
});

test('ready：標準姿勢 → 冇問題，有 3 秒／5 秒里程碑', () => {
  const c = new Coach({ drill: 'ready' });
  const { events, last } = run(c, hold(FPS * 6, {}));
  assert.deepEqual(last.issues, []);
  const ms = events.filter((e) => e.type === 'milestone').map((e) => e.sec);
  assert.deepEqual(ms, [3, 5]);
  assert.ok(c.bestHold > 5.5);
});

test('ready：企直 → 「重心過高」，膝部標紅', () => {
  const c = new Coach({ drill: 'ready' });
  const { last } = run(c, hold(30, { bent: false }));
  assert.equal(last.issues[0], 'knee');
  assert.ok(last.badJoints.has(25) && last.badJoints.has(26));
});

test('ready：雙腳太窄 / 拍頭太低 / 睇唔到全身', () => {
  let c = new Coach({ drill: 'ready' });
  assert.ok(run(c, hold(30, { stanceW: 0.3 })).last.issues.includes('stance'));
  c = new Coach({ drill: 'ready' });
  assert.ok(run(c, hold(30, { wrist: { x: -0.2, y: 0.1, z: -0.2 } })).last.issues.includes('paddleLow'));
  c = new Coach({ drill: 'ready' });
  assert.deepEqual(run(c, hold(30, { vis: 0.2 })).last.issues, ['visibility']);
});

const REST = { x: -0.15, y: 0.1, z: -0.3 };
test('dink：細動作 + 屈膝 → 每拍都係好球', () => {
  const c = new Coach({ drill: 'dink' });
  let frames = [];
  for (let i = 0; i < 4; i++) frames.push(...swingFrames({ rest: REST, back: { ...REST, z: -0.22 }, fwd: { ...REST, z: -0.5 } }));
  const { events } = run(c, frames);
  const shots = events.filter((e) => e.type === 'shot').map((e) => e.shot);
  assert.equal(shots.length, 4, `shots=${shots.length}`);
  assert.ok(shots.every((s) => s.ok), JSON.stringify(shots.map((s) => s.checks.filter((x) => !x.ok).map((x) => x.key))));
});

test('dink：大揮拍 → 「揮拍過大」，連續 3 球觸發發球機減速 10%', () => {
  const c = new Coach({ drill: 'dink' });
  const frames = [];
  for (let i = 0; i < 3; i++) frames.push(...swingFrames({ rest: REST, back: { x: -0.5, y: -0.3, z: 0.3 }, fwd: { x: 0.2, y: 0.0, z: -0.6 } }));
  const { events } = run(c, frames);
  const shots = events.filter((e) => e.type === 'shot').map((e) => e.shot);
  assert.equal(shots.length, 3);
  assert.ok(shots.every((s) => !s.ok && s.checks.some((x) => x.key === 'range' && !x.ok)));
  const m = events.filter((e) => e.type === 'machine');
  assert.equal(m.length, 1);
  assert.equal(m[0].dir, 'down');
  assert.equal(c.machine.speed, 90);
});

test('dink：企直擊球 → 「重心過高」', () => {
  const c = new Coach({ drill: 'dink' });
  const { events } = run(c, swingFrames({ rest: REST, back: { ...REST, z: -0.22 }, fwd: { ...REST, z: -0.5 }, bent: false }));
  const shot = events.find((e) => e.type === 'shot').shot;
  assert.equal(shot.checks.find((x) => x.key === 'knee').ok, false);
});

test('dink：連續 5 球好球 → 發球機加快', () => {
  const c = new Coach({ drill: 'dink' });
  const frames = [];
  for (let i = 0; i < 5; i++) frames.push(...swingFrames({ rest: REST, back: { ...REST, z: -0.22 }, fwd: { ...REST, z: -0.5 } }));
  const { events } = run(c, frames);
  const m = events.filter((e) => e.type === 'machine');
  assert.equal(m.length, 1);
  assert.equal(m[0].dir, 'up');
  assert.equal(c.machine.speed, 110);
  assert.equal(c.machine.pattern, '左右隨機組合球');
});

test('reaction：提示後揮向正確方向 → 記錄反應時間', () => {
  let r = 0;
  const seq = [0.3, 0.5, 0.7, 0.5, 0.2, 0.5, 0.8, 0.5]; // cue side / delays
  const c = new Coach({ drill: 'reaction', rng: () => seq[r++ % seq.length] });
  const rest = { x: -0.05, y: -0.2, z: -0.3 };
  let t = 0;
  const results = [];
  let pendingCue = null, cueAt = 0;
  for (let i = 0; i < FPS * 20; i++) {
    let wrist = rest;
    if (pendingCue) {
      const dtc = t - cueAt;
      const target = pendingCue === 'forehand' ? { x: -0.35, y: -0.2, z: -0.45 } : { x: 0.25, y: -0.2, z: -0.45 };
      if (dtc > 450 && dtc <= 600) wrist = lerp(rest, target, (dtc - 450) / 150);
      else if (dtc > 600 && dtc <= 900) wrist = target;
      else if (dtc > 900 && dtc <= 1100) wrist = lerp(target, rest, (dtc - 900) / 200);
      else if (dtc > 1100) pendingCue = null;
    }
    const { lm, wl } = pose({ wrist });
    const out = c.update(lm, wl, t);
    for (const e of out.events) {
      if (e.type === 'cue') { pendingCue = e.side; cueAt = t; }
      if (e.type === 'reaction') results.push(e);
    }
    t += DT;
  }
  assert.ok(results.length >= 3, `reactions=${results.length}`);
  assert.ok(results.every((e) => e.correct), JSON.stringify(results));
  assert.ok(results.every((e) => e.rt > 400 && e.rt < 700), JSON.stringify(results.map((e) => e.rt)));
  assert.ok(results.some((e) => e.want === 'backhand') && results.some((e) => e.want === 'forehand'));
});

test('summary：有時間軸同統計', () => {
  const c = new Coach({ drill: 'ready' });
  run(c, [...hold(FPS * 3, {}), ...hold(FPS * 3, { bent: false })]);
  const s = c.summary();
  assert.ok(s.timeline.length >= 5);
  assert.ok(s.postureRate > 40 && s.postureRate < 60, `rate=${s.postureRate}`);
  assert.ok(s.issueFrameCounts.knee > 0);
});

test('mistake：持續錯誤姿勢自動記錄，並生成 AI 糾正講解與冷卻保護', () => {
  const c = new Coach({ drill: 'ready' });
  const { events } = run(c, hold(FPS * 4, { bent: false }));
  const ms = events.filter((e) => e.type === 'mistake').map((e) => e.mistake);
  assert.equal(ms.length, 1, `expected 1 posture mistake in 4s (8s cooldown), got ${ms.length}`);
  assert.equal(ms[0].kind, 'posture');
  assert.equal(ms[0].key, 'knee');
  const g = buildMistakeGuide(ms[0]);
  assert.ok(g.title.includes('重心過高'));
  assert.ok(g.whatWrong.includes('170°'));
  assert.ok(g.howToFix.length >= 2);
  assert.ok(g.voiceScript.length > 20);
});

test('mistake：大揮拍擊球自動記錄，生成 Dink 專屬講解', () => {
  const c = new Coach({ drill: 'dink' });
  const { events } = run(c, swingFrames({ rest: REST, back: { x: -0.5, y: -0.3, z: 0.3 }, fwd: { x: 0.2, y: 0.0, z: -0.6 } }));
  const ms = events.filter((e) => e.type === 'mistake').map((e) => e.mistake);
  assert.equal(ms.length, 1);
  assert.equal(ms[0].kind, 'shot');
  assert.equal(ms[0].key, 'range');
  const g = buildMistakeGuide(ms[0]);
  assert.ok(g.title.includes('Dink'));
  assert.ok(g.badge.includes('第 1 拍'));
  assert.ok(g.howToFix.length >= 2);
  assert.ok(g.voiceScript.includes('Dink'));
});

console.log(`\n${passed} tests passed`);
