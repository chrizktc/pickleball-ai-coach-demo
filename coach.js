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

export function fmtTime(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export function buildMistakeGuide(m) {
  const d = m.drill || 'ready';
  const met = m.metrics || {};
  const kneeTh = TH.knee[d] || 155;
  const rangeTh = d === 'volley' ? TH.volleyRange : TH.dinkRange;
  const when = m.kind === 'shot' ? `第 ${m.shotIdx} 拍（${fmtTime(m.tSec)}）` : `喺 ${fmtTime(m.tSec)} 嗰段姿勢`;
  const sideName = (s) => (s === 'forehand' ? '正手' : s === 'backhand' ? '反手' : '中路');

  const specs = {
    knee: () => {
      const deg = Math.round(met.knee || 0);
      return {
        title: '重心過高（膝頭企得太直）',
        actual: `當時屈膝 ${deg}°`,
        target: `目標 ≤ ${kneeTh}°`,
        whatWrong: `${when}你嘅膝頭角度去到 ${deg}°，雙腳差唔多企直咗，令身體重心偏高。`,
        whyMatters: '重心高會拖慢左右啟動速度，而且網前接低波時會被迫彎腰「撈波」，好易將波打浮高俾對手扣殺。',
        howToFix: [
          '雙腳打開比肩膊略闊，膝頭主動微曲到約 135°–150°。',
          '想像臀部向後輕輕坐落一張高櫈，重心放喺前腳掌。',
          '接低波時用「雙腳再蹲低」去迎球，而唔係企直彎腰。',
        ],
        voiceScript: `睇返${when}，你嘅膝頭去到${deg}度，企得太直啦。匹克球網前重心一定要低，試下想像臀部輕輕坐落高櫈，將膝頭微曲到約140度，重心放前腳掌，咁樣移動同控制 Dink 都會穩陣好多。`,
      };
    },
    stance: () => {
      const st = (met.stance || 0).toFixed(2);
      return {
        title: '站位太窄（底盤唔夠穩）',
        actual: `當時站寬 ${st}× 肩寬`,
        target: `目標 ≥ ${TH.stance}× 肩寬`,
        whatWrong: `${when}你雙腳距離只有肩寬嘅 ${st} 倍，雙腳企得太埋。`,
        whyMatters: '站位太窄令下盤唔穩，橫向移動慢半拍，救邊線球時身體容易失平衡。',
        howToFix: [
          '雙腳再打開多半個至一個腳掌位，闊度約肩寬嘅 1.2 至 1.4 倍。',
          '腳尖微微向前或輕微外八，膝頭對準腳尖方向。',
          '保持重心喺雙腳中間，隨時可以向左右蹬出第一步。',
        ],
        voiceScript: `呢段${when}見到你雙腳企得太埋，只係肩寬嘅${st}倍。試下將雙腳打開到比肩膊闊少少，大概1.2倍肩寬，下盤企穩咗，左右移步就會快好多。`,
      };
    },
    lean: () => {
      const ln = Math.round(met.lean || 0);
      return {
        title: '上身過度前傾（彎腰唔係屈膝）',
        actual: `上身前傾 ${ln}°`,
        target: `目標 ≤ ${TH.lean}°`,
        whatWrong: `${when}你上身向前彎到 ${ln}°，超過咗建議嘅 ${TH.lean}° 上限。`,
        whyMatters: '過度彎腰會令重心向前仆，除咗容易觸網或踩入非截擊區（Kitchen），亦會影響視線同反應。',
        howToFix: [
          '挺直胸口同背部，保持上身只係輕微前傾（約 15°–30°）。',
          '想放低擊球點，應該靠「屈膝蹲低」而唔係彎低腰背。',
          '眼睛平視前方，確保睇清對手拍面動作。',
        ],
        voiceScript: `睇下${when}，你上身彎得太低，前傾去到${ln}度。記住放低重心係靠屈膝而唔係彎腰，試下挺直少少背部、收緊核心，用對腳蹲低去迎球，個人就唔會向前仆。`,
      };
    },
    paddleLow: () => ({
      title: '拍頭準備太低',
      actual: '拍頭垂低喺腰以下',
      target: '目標：舉高放胸前',
      whatWrong: `${when}你持拍手垂低咗落腰以下位置，未有擺好網前準備架勢。`,
      whyMatters: '網前球速快、反應時間短，拍頭太低的話，對手一加速平抽就會趕唔切舉拍防守。',
      howToFix: [
        '將球拍舉起放喺胸口前方，拍頭微微向上約 10 點至 11 點鐘方向。',
        '手肘微微離身放喺身體前面，唔好貼實肋骨。',
        '另一隻手可輕扶拍喉或保持喺身前協助平衡。',
      ],
      voiceScript: `${when}你個拍頭垂得太低啦。喺網前無論準備定防守，球拍都要舉起放喺胸前，手肘微微放喺身前，咁樣對手一快抽過嚟你先趕得切一推擋返過去。`,
    }),
    paddleBack: () => {
      const cm = Math.round((met.wristFront || 0) * 100);
      return {
        title: '球拍收得太後',
        actual: `身前距離 ${cm} cm`,
        target: '目標：雙手放身體前面',
        whatWrong: `${when}你持拍手收埋喺身體側面甚至身後（身前距離只得 ${cm} 厘米）。`,
        whyMatters: '球拍收喺身後會迫使你遲咗擊球，揮拍路徑變長，好難控制落點同方向。',
        howToFix: [
          '將雙手伸出少少，放喺胸前大約一隻前臂嘅距離。',
          '眼睛餘光要隨時睇到自己塊拍面喺前面。',
          '保持放鬆唔好聳肩，隨時可以短促前推。',
        ],
        voiceScript: `${when}你將球拍收得太貼身後啦。記住球拍一定要擺喺身體前面，大約喺胸前伸出少少嘅位置，令眼尾都睇到塊拍，咁先可以早啲喺身前迎擊來球。`,
      };
    },
    range: () => {
      const rg = (met.range || 0).toFixed(2);
      const isVolley = d === 'volley';
      return {
        title: isVolley ? '截擊揮拍過大（後拉太多）' : 'Dink 揮拍幅度過大',
        actual: `揮拍幅度 ${rg}× 肩寬`,
        target: `目標 ≤ ${rangeTh}× 肩寬`,
        whatWrong: `${when}你嘅揮拍幅度去到 ${rg} 倍肩寬（超過 ${rangeTh} 倍標準），動作太大。`,
        whyMatters: isVolley
          ? '網前截擊如果拉大拍，除咗趕唔切接快球，仲好易將波打飛出界。'
          : 'Dink 講求細膩控球，大幅度揮拍好難控制過網高度，極易打高變「大砲球」俾人殺。',
        howToFix: isVolley
          ? [
            '取消拉拍動作！球拍放喺胸前，見球直接向前「推擋」約 20–30 厘米。',
            '固定手腕角度，靠肩膊微推同借對手球速反彈過去。',
            '擊球後即刻煞停收拍，準備下一板快球。',
          ]
          : [
            '固定手腕唔好亂翻，用肩膊做鐘擺式輕推，後拉幅度唔超過一個拍面。',
            '跟隨揮拍（Follow-through）輕輕向上托起，送到過網就停。',
            '想像係「輕輕放個波過網」而唔係用力打過去。',
          ],
        voiceScript: isVolley
          ? `睇返${when}，你呢一板截擊拉拍拉得太大啦，揮拍去到${rg}倍肩寬。網前截擊唔好向後拉拍，直接由胸前短促向前推擋，擊完即停，咁樣既快又準。`
          : `睇返${when}，你呢板 Dink 揮拍幅度太大啦，去到${rg}倍肩寬。Dink 講求細動作，試下固定手腕，用肩膊好似鐘擺咁輕輕向上托過網，動作收細一半就會穩好多。`,
      };
    },
    front: () => {
      const cm = Math.round((met.front || 0) * 100);
      return {
        title: '擊球點偏後（太遲出拍）',
        actual: `擊球點身前 ${cm} cm`,
        target: `目標 ≥ ${Math.round(TH.front * 100)} cm`,
        whatWrong: `${when}你等到個波去到身體側面甚至身後先擊球（身前距離得 ${cm} 厘米）。`,
        whyMatters: '擊球點偏後會令拍面角度被迫打開，個波容易打高、打偏或者冇力控制落點。',
        howToFix: [
          '提早少少預判來球彈跳，雙手主動放喺身體前面迎球。',
          '確保擊球一刻，持拍手喺前腳膝頭前方，眼睛望住球撞上拍面。',
          '如果來球太深，寧願退半步留出空間，都唔好企死喺度身後撈波。',
        ],
        voiceScript: `留意${when}，你嘅擊球點偏後咗，差唔多去到身側先打。下次記得早少少預備，喺身體前面至少十厘米嘅位置迎擊個波，如果波太深就退半步，咁樣拍面角度先控制得好。`,
      };
    },
    low: () => ({
      title: 'Dink 擊球點太高',
      actual: '擊球位置偏高（腰以上）',
      target: '目標：膝頭至腰之間輕送',
      whatWrong: `${when}你喺比較高嘅位置擊打 Dink 球，手腕位置高過標準低球區。`,
      whyMatters: '太高位置做 Dink 好難造出柔和嘅過網下墜弧線，球容易飛過長俾對手直接截擊。',
      howToFix: [
        '先屈膝放低身體重心，等球落到膝頭至腰之間先出手。',
        '拍面保持微微打開，由下而上柔和托出低弧度短球。',
        '落點瞄準對手非截擊區（Kitchen）內，逼對手向上撈球。',
      ],
      voiceScript: `${when}你呢板 Dink 嘅擊球點偏高咗少少。打 Dink 嗰陣試下先屈膝蹲低，等個波落到膝頭至腰之間，由下而上輕輕托過網，弧線低啲就唔會俾對手扣殺。`,
    }),
    readyHigh: () => ({
      title: '截擊前預備拍頭太低',
      actual: '出拍前球拍低於胸口',
      target: '目標：截擊前拍頭放胸前',
      whatWrong: `${when}你出手截擊之前，拍頭垂低咗，要臨時由下向上抽起先接到波。`,
      whyMatters: '網前截擊如果由低位舉拍，時間會慢半拍，而且由下向上抽好易將波打飛。',
      howToFix: [
        '打完上一球之後，第一時間將拍頭回位到胸口高度。',
        '手肘微曲放喺身前，保持拍面正向對準來球方向。',
        '見波過嚟直接喺胸前向前短推，唔好先沉手再揮。',
      ],
      voiceScript: `睇返${when}，你截擊之前塊拍垂得太低啦，要臨時抽上嚟打。記住打完每一球都要即刻將拍頭回位到胸前，見波就平推過去，反應會快好多。`,
    }),
    side: () => {
      const want = sideName(m.metrics?.want);
      const got = sideName(m.metrics?.side);
      return {
        title: `反應方向出錯（提示${want}，出咗${got}）`,
        actual: `出拍：${got}`,
        target: `提示目標：${want}`,
        whatWrong: `${when}系統提示要打「${want}」，但你向「${got}」方向出咗拍。`,
        whyMatters: '實戰中喺網前鬥快，搶拍估錯邊會令身體重心鎖死，完全救唔到反方向來球。',
        howToFix: [
          '保持拍頭喺胸口正中，唔好提早傾向任何一邊。',
          '「先睇清／聽清提示、再轉肩引拍」，寧願慢 50 毫秒都唔好估錯邊。',
          '正手向持拍手同側打開，反手將拍面橫向移到胸前對側擋擊。',
        ],
        voiceScript: `${when}提示係打${want}，但你出咗${got}。練習嗰陣記得將球拍擺喺胸口正中，聽清楚提示先轉肩出拍，唔好急住估邊，準確度先係第一步。`,
      };
    },
  };

  const fn = specs[m.key];
  const g = fn ? fn() : {
    title: ISSUES[m.key]?.label || CHECKS[m.key]?.bad || '待改善動作',
    actual: '未達標準',
    target: '標準姿勢',
    whatWrong: `${when}系統偵測到動作未達標準。`,
    whyMatters: '保持穩定基本動作有助提升擊球一致性同減低失誤。',
    howToFix: [ADVICE[m.key] || '請依照畫面提示微調站位與揮拍幅度。'],
    voiceScript: `${when}動作有少少走樣，${ADVICE[m.key] || '試下放慢節奏做好標準姿勢。'}`,
  };
  return { ...g, badge: m.kind === 'shot' ? `第 ${m.shotIdx} 拍 · ${fmtTime(m.tSec)}` : `姿勢 · ${fmtTime(m.tSec)}` };
}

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
    this.lastCapturedIssueAt = {}; this.mistakes = []; this.mistakeSeq = 0;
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
      // 持續錯誤姿勢（≥ 1.0 秒）自動記錄（cup低），每類問題每 8 秒最多記錄一次
      if (!this.swing && active.length) {
        const k = active[0];
        if (k !== 'visibility' && (t - this.issueSince[k] >= 1000) && (t - (this.lastCapturedIssueAt[k] ?? -1e9) >= 8000)) {
          this.lastCapturedIssueAt[k] = t;
          const mistake = {
            id: ++this.mistakeSeq,
            kind: 'posture',
            key: k,
            drill: this.drill,
            tSec: (t - this.t0) / 1000,
            atMs: t,
            metrics: { knee: f.knee, stance: f.stance, lean: f.lean, wristH: f.wristH, wristFront: f.wristFront, cog: f.cog },
            checks: active.map((ak) => ({ key: ak, ok: false, label: ISSUES[ak].label })),
          };
          this.mistakes.push(mistake);
          events.push({ type: 'mistake', mistake });
        }
      }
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
    if (!ok) {
      const primary = checks.find((c) => !c.ok).key;
      const mistake = {
        id: ++this.mistakeSeq,
        kind: 'shot',
        key: primary,
        drill: this.drill,
        tSec: shot.t,
        atMs: sw.peakT,
        shotIdx: shot.idx,
        metrics: { knee: F.knee, range, front: F.wristFront, wristH: F.wristH, preWristH, speed: sw.peakSpeed, side, want, rt },
        checks,
      };
      this.mistakes.push(mistake);
      events.push({ type: 'mistake', mistake });
    }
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
      mistakeCount: this.mistakes.length,
      timeline: [...this.timeline],
      machine: { ...this.machine, log: [...this.machine.log] },
    };
  }
}
