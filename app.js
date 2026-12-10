// 이 파일이 하는 일: 근무 패턴(요일·시간)과 달력에서 고친 날을 바탕으로 그 달 "받아야 할 돈"을 계산하고, 근무 기록표·CSV·백업을 만든다.
// 저장은 이 기기 localStorage뿐이다. 서버도, 계정도, 외부 요청도 없다.
// 법 기준은 W008 보고서에 출처와 함께 적었다. 확인 못 한 기준은 계산에 넣지 않는다.
'use strict';
(() => {
const KEY = 'alba-ledger-v1';

// ---- 법 기준 (출처: 회사/사업부/보고/W008-알바-떼인-돈-장부.md) ----
// 최저임금 시간급. 표에 없는 해는 "미확인": 입력한 시급을 그대로 쓰고 경고를 띄운다.
const MIN_WAGE = { 2025: 10030, 2026: 10320, 2027: 10700 };
const NIGHT = [[0, 360], [1320, 1800], [2760, 2880]];   // 22:00~06:00 (분, 이틀치)
const DAY_LIMIT = 480, WEEK_LIMIT = 2400;              // 1일 8시간, 1주 40시간
const JUHU_MIN_WEEK = 900;                              // 1주 소정근로 15시간 이상
const DOW = ['일', '월', '화', '수', '목', '금', '토'];

// ---- 날짜 도우미 (모두 현지 시각, 'YYYY-MM-DD' 문자열) ----
const pad = n => String(n).padStart(2, '0');
const ds = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const pd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = pd(s); d.setDate(d.getDate() + n); return ds(d); };
const monday = s => { const d = pd(s); return addDays(s, -((d.getDay() + 6) % 7)); };
const toMin = t => { const m = /^(\d{1,2}):(\d{2})$/.exec(t || ''); return m ? (+m[1]) * 60 + (+m[2]) : null; };
const hm = min => { const h = Math.floor(min / 60), m = Math.round(min % 60); return m ? `${h}시간 ${m}분` : `${h}시간`; };
const hdec = min => (Math.round(min / 6) / 10).toString();   // 시간 소수 1자리
const won = n => Math.round(n).toLocaleString('ko-KR') + '원';

// ---- 데이터 정리 (백업 불러오기도 여기를 거친다) ----
function clean(o) {
  o = o && typeof o === 'object' ? o : {};
  const num = (v, max) => { const n = Math.floor(Number(String(v ?? '').replace(/[^0-9]/g, ''))); return n > 0 && n <= max ? n : 0; };
  const time = v => (toMin(v) !== null && toMin(v) < 1440 ? v.padStart(5, '0') : '');
  const shift = r => ({ s: time(r && r.s), e: time(r && r.e), b: Math.min(num(r && r.b, 600), 600) });
  const isD = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const out = { wage: num(o.wage, 999999), size: ['ge5', 'lt5', 'unk'].includes(o.size) ? o.size : 'unk', payday: num(o.payday, 31), pats: [], ov: {}, got: {}, tax: {}, bk: isD(o.bk) ? o.bk : '', irr: !!o.irr };
  // pats: 근무 패턴의 역사. [{from 이날부터, at 만든 날, pat {요일0~6: {s,e,b}}}]. 첫 from = 일 시작한 날.
  const src = Array.isArray(o.pats) ? o.pats : o.pat ? [{ from: o.from, pat: o.pat }] : [];
  for (const e of src) {
    if (!e || typeof e !== 'object') continue;
    const pat = {};
    for (let i = 0; i < 7; i++) { const r = e.pat && e.pat[i]; if (r) { const x = shift(r); if (x.s && x.e) pat[i] = x; } }
    out.pats.push({ from: isD(e.from) ? e.from : ds(new Date()).slice(0, 8) + '01', at: isD(e.at) ? e.at : ds(new Date()), pat });
    if (out.pats.length >= 50) break;
  }
  out.pats.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  if (!out.pats.length) out.pats.push({ from: ds(new Date()).slice(0, 8) + '01', at: ds(new Date()), pat: {} });
  for (const [k, r] of Object.entries(o.ov || {})) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || !r) continue;
    if (r.t === 'off' || r.t === 'abs') out.ov[k] = { t: r.t };
    else if (r.t === 'work') { const x = shift(r); if (x.s && x.e) out.ov[k] = Object.assign(x, { t: 'work', h: !!r.h }); }
  }
  for (const [k, v] of Object.entries(o.got || {})) if (/^\d{4}-\d{2}$/.test(k) && num(v, 99999999)) out.got[k] = num(v, 99999999);
  for (const [k, v] of Object.entries(o.tax || {})) if (/^\d{4}-\d{2}$/.test(k) && v) out.tax[k] = true;
  return out;
}

// ---- 계산 (화면과 분리: 시험할 때 window.AlbaCalc로 부른다) ----
// 그날 일한 내용: null(안 함) 또는 {s,e,b,h,kind}. kind: pat 패턴대로, chg 시간 바뀜, extra 대타·추가, off 쉼, abs 결근
// 그 날짜에 유효한 패턴 (일 시작한 날 전이면 빈 패턴)
function patAt(st, date) { let p = {}; for (const e of st.pats) if (e.from <= date) p = e.pat; return p; }
const latest = st => st.pats[st.pats.length - 1].pat;
function dayPlan(st, date) {
  const dow = pd(date).getDay(), p = patAt(st, date)[dow], o = st.ov[date];
  if (o) {
    if (o.t === 'off' || o.t === 'abs') return p ? { kind: o.t } : null;
    const same = p && p.s === o.s && p.e === o.e && p.b === o.b;
    return { s: o.s, e: o.e, b: o.b, h: !!o.h, kind: p ? (same ? 'pat' : 'chg') : 'extra' };
  }
  return p ? { s: p.s, e: p.e, b: p.b, h: false, kind: 'pat' } : null;
}
// 한 번 근무의 분 단위 계산. 퇴근이 출근보다 이르거나 같으면 다음 날 퇴근으로 본다.
function shiftMin(s, e, b) {
  const a = toMin(s); let z = toMin(e);
  if (a === null || z === null) return { span: 0, worked: 0, night: 0, brk: 0 };
  if (z <= a) z += 1440;
  const span = z - a, brk = Math.min(b || 0, span), worked = span - brk;
  let nightRaw = 0;
  for (const [x, y] of NIGHT) nightRaw += Math.max(0, Math.min(z, y) - Math.max(a, x));
  // 휴게가 몇 시에 있었는지 모르므로 휴게는 낮·밤에 시간 비율대로 나눠 뺀다 (보고서 "남은 위험" 참고).
  const night = span ? nightRaw * worked / span : 0;
  return { span, worked, night, brk };
}
// 약정(소정) 1주 근로시간(분) = 패턴의 요일별 근무시간 합
function weeklySched(st, date) { let t = 0; for (const p of Object.values(date ? patAt(st, date) : latest(st))) t += shiftMin(p.s, p.e, p.b).worked; return t; }
function rateFor(st, date) {
  const mw = MIN_WAGE[+date.slice(0, 4)];
  return { rate: Math.max(st.wage, mw || 0), mw: mw || null };
}

// 한 주(월~일)에 실제로 일한 분 (쉼·결근 제외)
function weekWorked(st, mon) {
  let t = 0;
  for (let i = 0; i < 7; i++) { const p = dayPlan(st, addDays(mon, i)); if (p && p.s) t += shiftMin(p.s, p.e, p.b).worked; }
  return t;
}
// 매주 시간이 다른 사람: 약정 시간을 모르니 이 주까지 최근 4주(일 시작한 뒤)의 실제 평균으로 추정한다 (제18조 3항의 4주 평균을 흉내 낸 추정).
function irrSched(st, mon) {
  let t = 0, n = 0;
  for (let k = 0; k < 4; k++) { const m = addDays(mon, -7 * k); if (addDays(m, 6) < st.pats[0].from) break; t += weekWorked(st, m); n++; }
  return n ? t / n : 0;
}
function calcMonth(st, ym) {
  const [y, m] = ym.split('-').map(Number);
  const first = `${ym}-01`, last = ds(new Date(y, m, 0));
  const inM = d => d.slice(0, 7) === ym;
  const sched = weeklySched(st, last);
  const r = { ym, base: 0, juhu: 0, night: 0, ot: 0, hol: 0, minGap: 0, workedMin: 0, nightMin: 0, otMin: 0, holMin: 0, days: [], weeks: [], warns: [], unknownYear: false, sched };
  for (let wk = monday(first); wk <= last; wk = addDays(wk, 7)) {
    const sun = addDays(wk, 6), w = { mon: wk, sun, worked: 0, regular: 0, dailyOT: 0, weeklyOT: 0, abs: false, workDays: 0, juhuMin: 0, juhuWhy: '', inMonth: inM(sun), pay: 0 };
    for (let i = 0; i < 7; i++) {
      const d = addDays(wk, i), p = dayPlan(st, d);
      if (!p) continue;
      if (p.kind === 'abs') { w.abs = true; if (inM(d)) r.days.push({ date: d, kind: 'abs' }); continue; }
      if (p.kind === 'off') { if (inM(d)) r.days.push({ date: d, kind: 'off' }); continue; }
      const x = shiftMin(p.s, p.e, p.b), { rate, mw } = rateFor(st, d);
      const dailyOT = p.h ? 0 : Math.max(0, x.worked - DAY_LIMIT);
      const holIn8 = p.h ? Math.min(x.worked, DAY_LIMIT) : 0, holOver8 = p.h ? Math.max(0, x.worked - DAY_LIMIT) : 0;
      w.worked += x.worked; w.workDays += x.worked > 0 ? 1 : 0;
      if (!p.h) { w.regular += x.worked - dailyOT; w.dailyOT += dailyOT; }
      if (inM(d)) {
        r.base += x.worked / 60 * rate;
        if (mw && st.wage < mw) r.minGap += x.worked / 60 * (mw - st.wage);
        if (!mw) r.unknownYear = true;
        r.night += x.night / 60 * rate * 0.5;
        r.ot += dailyOT / 60 * rate * 0.5;
        r.hol += (holIn8 * 0.5 + holOver8 * 1.0) / 60 * rate;
        r.workedMin += x.worked; r.nightMin += x.night; r.otMin += dailyOT; r.holMin += holIn8 + holOver8;
        r.days.push({ date: d, kind: p.kind, s: p.s, e: p.e, b: x.brk, h: p.h, worked: x.worked, night: x.night, span: x.span });
        // 휴게 법정 최소 (제54조): 4시간 이상 30분, 8시간 이상 1시간
        const need = x.worked >= 480 ? 60 : x.worked >= 240 ? 30 : 0;
        if (x.brk < need) r.warns.push({ d, four: x.worked === 240 });
      }
    }
    w.weeklyOT = Math.max(0, w.regular - WEEK_LIMIT);
    const sched = st.irr ? irrSched(st, wk) : weeklySched(st, sun); w.sched = sched; w.est = st.irr;
    // 주휴수당 (제55조·제18조 3항·시행령 제30조): 약정 주 15시간 이상 + 약정한 날 결근 없음. 시간 = 약정 주 시간/40×8 (최대 8시간)
    if (sched < JUHU_MIN_WEEK) w.juhuWhy = st.irr ? '최근 4주 평균 15시간 미만' : '약정 주 15시간 미만';
    else if (w.abs) w.juhuWhy = '결근 있음';
    else if (!w.workDays) w.juhuWhy = '이 주 근무 없음';
    else w.juhuMin = Math.min(sched, WEEK_LIMIT) / 5;
    if (w.inMonth) {
      const { rate } = rateFor(st, sun);
      const mw = MIN_WAGE[+sun.slice(0, 4)];
      r.juhu += w.juhuMin / 60 * rate;
      if (mw && st.wage < mw) r.minGap += w.juhuMin / 60 * (mw - st.wage);
      r.ot += w.weeklyOT / 60 * rate * 0.5;
      r.otMin += w.weeklyOT;
    }
    r.weeks.push(w);
  }
  for (const k of ['base', 'juhu', 'night', 'ot', 'hol', 'minGap']) r[k] = Math.round(r[k]);
  r.extra = r.night + r.ot + r.hol;
  r.lt5 = r.base + r.juhu;           // 5인 미만: 가산수당 없음
  r.ge5 = r.lt5 + r.extra;           // 5인 이상: 연장·야간·휴일 가산 포함
  r.total = st.size === 'ge5' ? r.ge5 : r.lt5;
  return r;
}

// ---- 매주 바뀌는 스케줄: 여러 날 한 번에, 지난주 복사, 자주 쓰는 시간 ----
// 여러 날에 같은 시간(sh={s,e,b}) 넣기. sh가 null이면 "쉼". 패턴과 같은 시간이면 고친 기록을 지워 "원래대로"로 둔다.
function applyShift(st, dates, sh, h) {
  for (const d of dates) {
    const p = patAt(st, d)[pd(d).getDay()];
    if (!sh) { if (p) st.ov[d] = { t: 'off' }; else delete st.ov[d]; continue; }
    if (p && !h && p.s === sh.s && p.e === sh.e && p.b === sh.b) delete st.ov[d];
    else st.ov[d] = { t: 'work', s: sh.s, e: sh.e, b: sh.b, h: !!h };
  }
}
// fromMon 주(월~일)에 실제로 일한 그대로 toMon 주를 덮어쓴다. 쉼·결근·안 한 날은 "안 일함(패턴 날이면 쉼)"으로.
function copyWeek(st, fromMon, toMon) {
  for (let i = 0; i < 7; i++) {
    const p = dayPlan(st, addDays(fromMon, i)), dst = addDays(toMon, i);
    applyShift(st, [dst], p && p.s ? { s: p.s, e: p.e, b: p.b } : null, p && p.h);
  }
}
const weekHasWork = (st, mon) => { for (let i = 0; i < 7; i++) { const p = dayPlan(st, addDays(mon, i)); if (p && p.s) return true; } return false; };
// 자주 쓰는 시간 = 최근에 직접 넣은 시간 + 지금 패턴의 시간 (겹치는 것 빼고 최대 4개). 따로 설정할 필요 없음.
function presets(st) {
  const out = [], seen = new Set();
  const add = x => { const k = `${x.s}-${x.e}-${x.b}`; if (!seen.has(k) && out.length < 4) { seen.add(k); out.push({ s: x.s, e: x.e, b: x.b }); } };
  for (const k of Object.keys(st.ov).sort().reverse()) if (st.ov[k].t === 'work') add(st.ov[k]);
  for (const x of Object.values(latest(st))) add(x);
  return out;
}

// ---- 상태와 저장 ----
const $ = id => document.getElementById(id);
if (typeof document === 'undefined' || !$('grid')) { if (typeof window !== 'undefined') window.AlbaCalc = { clean, calcMonth, shiftMin, dayPlan, patAt, applyShift, copyWeek, presets, MIN_WAGE }; return; }
window.AlbaCalc = { clean, calcMonth, shiftMin, dayPlan, patAt, applyShift, copyWeek, presets, MIN_WAGE };

function load() { try { return clean(JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) { return clean({}); } }
let st = load();
let view = ds(new Date()).slice(0, 7);
let saveFailed = false;
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(st)); saveFailed = false; }
  catch (e) { saveFailed = true; say('이 브라우저는 저장이 막혀 있어요 (사생활 모드?). 창을 닫으면 사라지니 백업 파일을 받아 두세요.', true); }
}
function say(t, err) { for (const id of ['msg', 'calMsg']) { const m = $(id); m.textContent = t; m.className = 'msg' + (err ? ' err' : ''); } }
const ready = () => st.wage > 0 && (st.irr || Object.keys(latest(st)).length > 0);

// ---- 화면 셋: setup(처음 설정 슬라이드) · home(돈·달력) · more(더보기) ----
// 2026-12-10 5차 (대표 지적: "너무 산만하고 tmi가 많다"): 홈에는 돈과 달력만, 나머지는 전부 더보기로.
let screen = 'home';
function show() { for (const id of ['setup', 'home', 'more']) $(id).hidden = screen !== id; }
const thisYM = () => ds(new Date()).slice(0, 7);

// ---- 처음 설정: 한 화면에 질문 하나 ----
// 패턴을 고칠 때: 오래 쓴 패턴이면 "이번 달부터 바뀐 건지" 한 번 묻는다. 그래야 지난 달 계산이 안 바뀐다.
let askedSplit = false;
function editPat(fn) {
  const today = ds(new Date()), cut = today.slice(0, 8) + '01', last = st.pats[st.pats.length - 1];
  const old = (Date.now() - pd(last.at)) / 864e5 > 7;
  if (!askedSplit && old && last.from < cut && Object.keys(last.pat).length) {
    askedSplit = true;
    if (confirm('근무 시간이 이번 달부터 바뀐 건가요?\n\n확인: 이번 달부터 새 시간 (지난 달 계산은 그대로)\n취소: 처음부터 잘못 넣었어요 (지난 달도 다시 계산)')) {
      st.pats.push({ from: cut, at: today, pat: JSON.parse(JSON.stringify(last.pat)) });
    }
  }
  fn(latest(st)); save();
}
// 슬라이드에서 고르는 동안은 초안(dr)에만 담고, 시간까지 정해야 패턴에 넣는다 (시간을 몰래 채워 넣지 않기).
let dr = null, slide = 0;
const ORDER = [1, 2, 3, 4, 5, 6, 0];
function initDraft() {
  const P = latest(st), keys = ORDER.filter(i => P[i]), f = keys.length ? P[keys[0]] : null;
  const same = keys.every(i => P[i].s === f.s && P[i].e === f.e && P[i].b === f.b);
  dr = { days: new Set(keys), s: f && same ? f.s : '', e: f && same ? f.e : '', b: f && same ? f.b : 0, per: !same, perT: {}, back: ready() };
  for (const i of keys) dr.perT[i] = { s: P[i].s, e: P[i].e, b: P[i].b };
}
const slides = () => ['wage', 'days', ...(dr.days.size ? ['time'] : []), 'start'];
function openSetup() { initDraft(); slide = 0; screen = 'setup'; show(); drawSetup(); window.scrollTo(0, 0); }
function setupErr(t) { $('setupErr').textContent = t || ''; }
const brk = v => Math.min(600, Math.max(0, parseInt(v, 10) || 0));
// ---- 시간 고르기: 룰렛(휠) 3줄 [오전/오후][1~12시][분] (대표 피드백 2026-12-10 "룰렛 돌리는 모양에 스크롤") ----
// 값은 예전처럼 "HH:MM" 문자열. 퇴근이 출근보다 이르면 다음 날 퇴근(밤샘)으로 계산하는 건 shiftMin이 그대로 한다.
// 휠을 돌려도 "확인"을 누르기 전에는 저장하지 않는다 (몰래 채워 넣지 않기).
const hLabel = h => h < 12 ? `오전 ${h || 12}시` : `오후 ${h === 12 ? 12 : h - 12}시`;
const tLabel = v => { const x = toMin(v); return x === null ? '골라 주세요' : hLabel(Math.floor(x / 60)).replace('시', `:${pad(x % 60)}`); };
function chip(text, on, fn) {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'chip'; b.textContent = text;
  b.setAttribute('aria-pressed', on ? 'true' : 'false'); b.onclick = fn; return b;
}
const ROW = 40;   // 휠 한 칸 높이(px). CSS .wi 높이와 같아야 한다.
let tp = null;    // 열려 있는 시간 고르기 창의 상태 {ap 0/1, h12 0~11, m, mins, onSet, onDone}
function fillWheel(id, labels) {
  const el = $(id); el.textContent = '';
  labels.forEach((t, i) => { const d = document.createElement('div'); d.className = 'wi'; d.dataset.i = i; d.textContent = t; el.appendChild(d); });
}
const setIdx = (id, i) => { $(id).scrollTop = i * ROW; };
function readWheel(id) {
  if (!tp) return;
  const el = $(id), n = el.children.length;
  let i = Math.max(0, Math.min(n - 1, Math.round(el.scrollTop / ROW)));
  if (id === 'wH') {
    tp.h12 = i % 12;
    if (i < 12 || i >= 24) { i = tp.h12 + 12; setIdx('wH', i); }   // 시 휠은 3번 반복해 두고 가운데 묶음으로 몰래 되돌린다 (끝없이 도는 느낌)
  } else if (id === 'wAp') tp.ap = i;
  else tp.m = tp.mins[i];
  if (Math.abs(el.scrollTop - i * ROW) > 1) el.scrollTop = i * ROW;   // 반쯤 멈춘 휠은 칸 가운데로 맞춘다
  [...el.children].forEach((c, k) => c.classList.toggle('on', k === i));
  drawNow();
}
const tpValue = () => `${pad(tp.ap * 12 + tp.h12)}:${pad(tp.m)}`;
function drawNow() {
  $('tpNow').textContent = tLabel(tpValue());
  $('tpDawn').textContent = tp.ap === 0 && tp.h12 < 6 ? '새벽이에요' : '';
}
for (const id of ['wAp', 'wH', 'wM']) {
  const el = $(id);
  el.addEventListener('scroll', () => { clearTimeout(el._t); el._t = setTimeout(() => readWheel(id), 100); });
  el.addEventListener('scrollend', () => { clearTimeout(el._t); readWheel(id); });
  el.addEventListener('click', e => {
    const it = e.target.closest('.wi'); if (!it) return;
    el.scrollTo({ top: +it.dataset.i * ROW, behavior: 'smooth' });
    clearTimeout(el._c); el._c = setTimeout(() => { if (tp) { el.scrollTop = +it.dataset.i * ROW; readWheel(id); } }, 450);   // 부드럽게 굴러가다 멈춰도 그 칸으로
  });
}
// cur: 지금 값, def: 비어 있을 때 휠을 처음 놓을 자리 (보여 주기만, 저장 안 함)
function pickTime(title, cur, def, onSet, onDone) {
  const x = toMin(cur) !== null ? toMin(cur) : toMin(def) !== null ? toMin(def) : 18 * 60;
  const H = Math.floor(x / 60), m = x % 60, mins = [0, 10, 20, 30, 40, 50];
  if (!mins.includes(m)) { mins.push(m); mins.sort((a, b) => a - b); }
  tp = { ap: H >= 12 ? 1 : 0, h12: H % 12, m, mins, onSet, onDone };
  $('tpTitle').textContent = title;
  fillWheel('wAp', ['오전', '오후']);
  const hs = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(h => `${h}시`);
  fillWheel('wH', [...hs, ...hs, ...hs]);
  fillWheel('wM', mins.map(pad));
  $('tp').showModal();
  setIdx('wAp', tp.ap); setIdx('wH', tp.h12 + 12); setIdx('wM', mins.indexOf(m));
  for (const id of ['wAp', 'wH', 'wM']) readWheel(id);
}
function closeTp() { const t = tp; tp = null; if ($('tp').open) $('tp').close(); return t; }
$('tpOk').onclick = () => {
  if (!tp) return;
  for (const id of ['wAp', 'wH', 'wM']) readWheel(id);   // 아직 멈추는 중인 휠도 지금 자리로 읽는다
  const v = tpValue(), t = closeTp();
  t.onSet(v); if (t.onDone) t.onDone();
};
$('tp').onclick = e => { if (e.target === $('tp')) closeTp(); };   // 바깥(어두운 곳) 누르면 저장 없이 닫기
// 시간 버튼 하나: 누르면 고르기 창. get/set은 값을 어디에 둘지 (초안 또는 숨은 input).
function timeField(label, get, set, opts) {
  opts = opts || {};
  const wrap = document.createElement('div'); wrap.className = 'tfield';
  const s = document.createElement('span'); s.className = 'small mute'; s.textContent = label;
  const b = document.createElement('button'); b.type = 'button'; b.className = 'tbtn';
  const draw = () => { const v = get(); b.textContent = tLabel(v); b.classList.toggle('empty', toMin(v) === null); };
  b.onclick = () => pickTime(label, get(), opts.def ? opts.def() : '', v => { set(v); draw(); }, opts.done);
  draw(); wrap.append(s, b); wrap.draw = draw; return wrap;
}
const BRKS = [[0, '없음'], [30, '30분'], [60, '1시간'], [90, '1시간 반']];
function breakField(get, set) {
  const wrap = document.createElement('div'); wrap.className = 'bfield';
  const draw = () => {
    wrap.textContent = '';
    const s = document.createElement('span'); s.className = 'small mute'; s.textContent = '휴게'; wrap.appendChild(s);
    const row = document.createElement('div'); row.className = 'chips b';
    const cur = brk(get()), list = BRKS.some(([v]) => v === cur) ? BRKS : [...BRKS, [cur, `${cur}분`]];
    for (const [v, t] of list) row.appendChild(chip(t, v === cur, () => { set(v); draw(); }));
    wrap.appendChild(row);
  };
  draw(); wrap.draw = draw; return wrap;
}
// 출근·퇴근·휴게 한 묶음. 출근을 고르고 "확인"하면 퇴근이 비어 있을 때 퇴근 창이 바로 열린다 (휠은 출근+4시간 자리에서 시작, 저장은 확인 때만).
function timeInputs(t, onSet) {
  const wrap = document.createElement('div'); wrap.className = 'tgroup';
  const row = document.createElement('div'); row.className = 'trow';
  const plus4 = () => { const x = toMin(t.s); return x === null ? '22:00' : `${pad((Math.floor(x / 60) + 4) % 24)}:${pad(x % 60)}`; };
  const endF = timeField('퇴근', () => t.e, v => { onSet('e', v); setupErr(); }, { def: plus4 });
  const startF = timeField('출근', () => t.s, v => { onSet('s', v); setupErr(); }, { def: () => '18:00', done: () => { if (toMin(t.e) === null) endF.querySelector('button').click(); } });
  row.append(startF, endF);
  wrap.append(row, breakField(() => t.b, v => { onSet('b', v); setupErr(); }));
  return wrap;
}
// 날짜 고치기 창·여러 날 고르기: 숨은 input에 값을 두고 버튼으로 고른다 (읽는 코드는 그대로).
const bound = [];
function bindTimes(boxId, sId, eId, bId) {
  const v = id => ({ get: () => $(id).value, set: x => { $(id).value = String(x); } });
  const S = v(sId), E = v(eId), B = v(bId);
  const row = document.createElement('div'); row.className = 'trow';
  const fs = timeField('출근', S.get, S.set), fe = timeField('퇴근', E.get, E.set), fb = breakField(B.get, B.set);
  row.append(fs, fe); $(boxId).append(row, fb);
  bound.push(fs, fe, fb);
}
const drawBound = () => { for (const f of bound) f.draw(); };
function drawSetup() {
  const list = slides(); if (slide >= list.length) slide = list.length - 1;
  const cur = list[slide];
  for (const el of document.querySelectorAll('.slide')) el.hidden = el.dataset.s !== cur;
  const dots = $('dots'); dots.textContent = '';
  list.forEach((_, i) => { const s = document.createElement('i'); if (i === slide) s.className = 'on'; dots.appendChild(s); });
  setupErr();
  $('back').hidden = !slide && !dr.back;
  $('back').textContent = slide ? '이전' : '홈으로';
  $('nextBtn').textContent = slide < list.length - 1 ? '다음' : dr.back ? '저장' : '시작하기';
  if (cur === 'wage') {
    $('wage').value = st.wage || '';
    const y = new Date().getFullYear(), mw = MIN_WAGE[y];
    $('minBtn').hidden = !mw;
    if (mw) $('minBtn').textContent = `최저시급 넣기 (${y}년 ${mw.toLocaleString('ko-KR')}원)`;
    wageNote();
  }
  if (cur === 'days') {
    const box = $('dows'); box.textContent = '';
    for (const i of ORDER) {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = DOW[i];
      b.setAttribute('aria-pressed', dr.days.has(i) ? 'true' : 'false');
      b.onclick = () => { if (dr.days.has(i)) dr.days.delete(i); else dr.days.add(i); drawSetup(); };
      box.appendChild(b);
    }
    $('irrBtn').textContent = st.irr ? '매주 달라요 (선택됨 · 누르면 취소)' : '매주 요일·시간이 달라요';
    $('irrBtn').classList.toggle('on', st.irr);
    $('irrNote').hidden = !st.irr;
  }
  if (cur === 'time') {
    const days = ORDER.filter(i => dr.days.has(i));
    $('timeQ').textContent = `${days.map(i => DOW[i]).join('·')}요일, 몇 시부터 몇 시까지?`;
    const one = $('timeOne'); one.textContent = '';
    const rows = $('dayRows'); rows.textContent = '';
    if (!dr.per) one.appendChild(timeInputs(dr, (k, v) => { dr[k] = v; }));
    else for (const i of days) {
      const t = dr.perT[i] || (dr.perT[i] = { s: dr.s, e: dr.e, b: dr.b });
      const row = document.createElement('div'); row.className = 'dayrow';
      const b = document.createElement('b'); b.textContent = DOW[i]; row.appendChild(b);
      row.appendChild(timeInputs(t, (k, v) => { t[k] = v; }));
      rows.appendChild(row);
    }
    $('perBtn').hidden = days.length < 2;
    $('perBtn').textContent = dr.per ? '모든 요일 같은 시간으로' : '요일마다 다르게';
  }
  if (cur === 'start') $('start').value = st.pats[0].from;
}
function wageNote() {
  const y = new Date().getFullYear(), mw = MIN_WAGE[y];
  $('wageNote').textContent = st.wage && mw && st.wage < mw ? `${y}년 최저시급(${mw.toLocaleString('ko-KR')}원)보다 낮아요. 계산은 최저시급으로 해요.` : '';
}
function timesOk() {
  for (const i of dr.days) {
    const t = dr.per ? dr.perT[i] || {} : dr;
    if (toMin(t.s) === null || toMin(t.e) === null) return '출근·퇴근 시간을 넣어 주세요.';
    if (t.s === t.e) return '출근과 퇴근 시간이 같아요.';
  }
  return '';
}
function commitPat() {
  const want = {};
  for (const i of ORDER) if (dr.days.has(i)) { const t = dr.per ? dr.perT[i] : dr; want[i] = { s: t.s, e: t.e, b: brk(t.b) }; }
  const now = {}; for (const [k, p] of Object.entries(latest(st))) now[k] = { s: p.s, e: p.e, b: p.b };
  if (JSON.stringify(now) === JSON.stringify(want)) return;
  editPat(P => { for (const k of Object.keys(P)) delete P[k]; Object.assign(P, want); });
}
function finish() {
  const first = !dr.back;
  dr = null; screen = 'home'; view = thisYM();
  if (first && st.irr) sel = new Set();   // 매주 다른 사람: 바로 날짜 고르기로
  render(); window.scrollTo(0, 0);
}
$('nextBtn').onclick = () => {
  const cur = slides()[slide];
  if (cur === 'wage' && !st.wage) return setupErr('시급을 넣어 주세요.');
  if (cur === 'days') {
    if (!dr.days.size && !st.irr) return setupErr('일하는 요일을 하나 이상 누르세요.');
    if (!dr.days.size) commitPat();
  }
  if (cur === 'time') { const e = timesOk(); if (e) return setupErr(e); commitPat(); }
  if (slide < slides().length - 1) { slide++; drawSetup(); window.scrollTo(0, 0); return; }
  finish();
};
$('back').onclick = () => { if (slide) { slide--; drawSetup(); } else { dr = null; screen = 'home'; render(); } };
$('wage').oninput = () => { st.wage = clean({ wage: $('wage').value }).wage; save(); wageNote(); setupErr(); };
$('minBtn').onclick = () => { const mw = MIN_WAGE[new Date().getFullYear()]; if (mw) { st.wage = mw; save(); $('wage').value = mw; wageNote(); setupErr(); } };
$('irrBtn').onclick = () => { st.irr = !st.irr; save(); drawSetup(); };
$('perBtn').onclick = () => {
  if (dr.per) { const t = dr.perT[ORDER.find(i => dr.days.has(i))]; if (t && !dr.s && !dr.e) Object.assign(dr, { s: t.s, e: t.e, b: t.b }); }
  dr.per = !dr.per; drawSetup();
};
function setStart(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return;
  if (st.pats[1] && v >= st.pats[1].from) { setupErr(`시작한 날은 시간 바뀐 날(${st.pats[1].from})보다 앞이어야 해요.`); $('start').value = st.pats[0].from; return; }
  setupErr(); st.pats[0].from = v; $('start').value = v; save();
}
$('start').onchange = () => setStart($('start').value);
$('thisMonth').onclick = () => setStart(thisYM() + '-01');

// ---- 달력 ----
function drawCal(res) {
  const [y, m] = view.split('-').map(Number);
  $('calTitle').textContent = y === new Date().getFullYear() ? `${m}월` : `${y}년 ${m}월`;
  const g = $('grid'); g.textContent = '';
  const first = `${view}-01`, lead = (pd(first).getDay() + 6) % 7, n = new Date(y, m, 0).getDate(), today = ds(new Date());
  for (let i = 0; i < lead; i++) { const s = document.createElement('span'); s.className = 'day blank'; g.appendChild(s); }
  const byDate = {}; for (const d of res.days) byDate[d.date] = d;
  for (let i = 1; i <= n; i++) {
    const d = `${view}-${pad(i)}`, x = byDate[d], b = document.createElement('button');
    b.type = 'button'; b.className = 'day';
    let t = '';
    if (x) {
      b.classList.add({ pat: 'work', chg: 'chg', extra: 'chg', off: 'off', abs: 'abs' }[x.kind]);
      if (x.h) b.classList.add('hol');
      t = x.kind === 'off' ? '쉼' : x.kind === 'abs' ? '결근' : `${x.s.replace(':00', '')}-${x.e.replace(':00', '')}`;
    }
    if (d === today) b.classList.add('today');
    if (sel && sel.has(d)) b.classList.add('sel');
    if (st.payday && (i === st.payday || (st.payday > n && i === n))) b.classList.add('pay');
    b.innerHTML = `<span class="d">${i}</span><span class="t"></span>`;
    b.querySelector('.t').textContent = t;
    b.setAttribute('aria-label', `${m}월 ${i}일 ${t || '근무 없음'}${b.classList.contains('pay') ? ' 급여일' : ''}`);
    b.onclick = () => { if (sel) { if (sel.has(d)) sel.delete(d); else sel.add(d); render(); } else openDay(d); };
    g.appendChild(b);
  }
}

// ---- 여러 날 고르기 ----
let sel = null;   // null = 보통 모드, Set = 고르는 중
function fmt(x) { return `${x.s.replace(':00', '')}~${x.e.replace(':00', '')}${x.b ? ` (휴게${x.b})` : ''}`; }
function drawSel() {
  const on = !!sel;
  $('selBar').hidden = !on;
  $('selBtn').textContent = on ? '고르기 끝' : '여러 날 고르기';
  $('selBtn').setAttribute('aria-pressed', on ? 'true' : 'false');
  if (!on) return;
  const pre = presets(st);
  $('selCount').textContent = !sel.size ? '달력에서 일한 날을 모두 누르세요.' : pre.length ? `${sel.size}일 골랐어요. 시간을 누르면 들어가요.` : `${sel.size}일 골랐어요. 시간을 정하고 "이 시간으로 넣기".`;
  const box = $('presets'); box.textContent = '';
  if (!pre.length) $('selBar').querySelector('details').open = true;
  for (const x of pre) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = fmt(x);
    b.onclick = () => applySel(x);
    box.appendChild(b);
  }
}
function applySel(x) {
  if (!sel || !sel.size) return say('먼저 달력에서 날짜를 누르세요.', true);
  const n = sel.size;
  applyShift(st, [...sel], x, false);
  sel = new Set(); save(); render();
  say(x ? `${n}일에 ${fmt(x)} 넣었어요.` : `${n}일을 쉼으로 바꿨어요.`);
}
function thisMon() { return monday(ds(new Date())); }
function copyLastWeek() {
  const to = thisMon(), from = addDays(to, -7);
  if (!weekHasWork(st, from)) return say('지난주에 넣은 근무가 없어요. "여러 날 고르기"로 넣어 주세요.', true);
  if (weekHasWork(st, to) && !confirm('이번 주에 이미 넣은 근무가 있어요. 지난주 그대로 덮어쓸까요?')) return;
  copyWeek(st, from, to); save();
  view = thisYM();
  render();
  say(`지난주(${+from.slice(5, 7)}/${+from.slice(8)}~) 근무를 이번 주에 넣었어요.`);
}
function drawNag() {
  const mon = thisMon();
  const show = ready() && !weekHasWork(st, mon) && (st.irr || weekHasWork(st, addDays(mon, -7))) && mon >= st.pats[0].from.slice(0, 8) + '01';
  $('nag').hidden = !show;
  const had = weekHasWork(st, addDays(mon, -7));
  $('nagCopy').hidden = !had;
  if (show) $('nagText').textContent = `이번 주(${+mon.slice(5, 7)}/${+mon.slice(8)}~) 근무를 아직 안 넣었어요.`;
}

// ---- 날짜 하나 고치기 ----
function openDay(d) {
  const dow = pd(d).getDay(), p = patAt(st, d)[dow], o = st.ov[d], cur = dayPlan(st, d);
  $('dlgTitle').textContent = `${+d.slice(5, 7)}월 ${+d.slice(8)}일 (${DOW[dow]})`;
  $('dlgPat').textContent = p ? `원래 ${p.s}~${p.e}${p.b ? `, 휴게 ${p.b}분` : ''}` : '원래 안 일하는 날';
  const kinds = p ? [['pat', '원래대로 일함'], ['chg', '시간이 달랐어요'], ['off', '쉼 (가게 사정·사장과 합의)'], ['abs', '결근 (내가 빠짐)']] : [['none', '안 일함'], ['extra', '대타·추가로 일함']];
  const now = !o ? (p ? 'pat' : st.irr ? 'extra' : 'none') : o.t === 'work' ? (p ? (cur.kind === 'pat' ? 'pat' : 'chg') : 'extra') : o.t;
  const fs = $('dlgKinds'); fs.textContent = '';
  for (const [v, label] of kinds) {
    const l = document.createElement('label'); l.innerHTML = '<input type="radio" name="kind">'; l.append(' ' + label);
    const r = l.querySelector('input'); r.value = v; r.checked = v === now; r.onchange = sync; fs.appendChild(l);
  }
  // 처음 넣는 날이면 가장 최근에 직접 넣은 시간을 미리 채운다 (창 안에 보이므로 몰래 채우는 게 아님)
  const recent = Object.keys(st.ov).sort().reverse().map(k => st.ov[k]).find(x => x.t === 'work');
  const base = cur && cur.s ? cur : p || recent || { s: '18:00', e: '22:00', b: 0 };
  $('dS').value = base.s; $('dE').value = base.e; $('dB').value = String(base.b || 0); $('dH').checked = !!(cur && cur.h); drawBound();
  function sync() {
    const k = fs.querySelector('input:checked').value;
    $('dlgTimes').hidden = !(k === 'chg' || k === 'extra');
    $('dHolRow').hidden = !(k === 'pat' || k === 'chg' || k === 'extra');
  }
  sync();
  const dlg = $('dlg');
  // 저장은 close 이벤트가 아니라 submit에서 한다 (close 이벤트가 안 오는 브라우저가 있었다, 2026-12-10).
  $('dlgForm').onsubmit = e => {
    e.preventDefault();
    const v = e.submitter ? e.submitter.value : 'ok';
    dlg.close(v);
    if (v !== 'ok') return;
    const k = fs.querySelector('input:checked').value, h = $('dH').checked;
    const b = brk($('dB').value);
    if (k === 'none') delete st.ov[d];
    else if (k === 'off' || k === 'abs') st.ov[d] = { t: k };
    else if (k === 'pat') { if (h) st.ov[d] = { t: 'work', s: p.s, e: p.e, b: p.b, h: true }; else delete st.ov[d]; }
    else {
      if (toMin($('dS').value) === null || toMin($('dE').value) === null) return say('출근·퇴근 시간을 넣어 주세요.', true);
      st.ov[d] = { t: 'work', s: $('dS').value, e: $('dE').value, b, h };
    }
    save(); render();
  };
  if (typeof dlg.showModal === 'function') dlg.showModal(); else alert('이 브라우저는 날짜 고치기 창을 못 띄워요. 크롬이나 사파리 최신판을 써 주세요.');
}

// ---- 홈: 받아야 할 돈 하나 + 받은 돈 비교 한 줄 ----
function drawPay(res) {
  $('payLabel').textContent = `받아야 할 돈${st.size === 'unk' && res.extra ? ' (5인 미만 기준)' : ''}`;
  $('total').textContent = won(res.total);
  if (document.activeElement !== $('got')) $('got').value = st.got[view] || '';
  $('tax33').checked = !!st.tax[view];
  drawDiff(res);
}
function drawDiff(res) {
  const g = st.got[view], D = $('diff'), sub = $('diffSub');
  sub.textContent = '';
  if (!g) { D.textContent = ''; D.className = 'diff'; return; }
  const gross = st.tax[view] ? Math.round(g / 0.967) : g;
  const gap = res.total - gross;
  if (gap > 0) { D.textContent = `덜 받은 돈 ${won(gap)}`; D.className = 'diff bad'; }
  else { D.textContent = `다 받았어요${gap < 0 ? ` (${won(-gap)} 더 받음)` : ''}`; D.className = 'diff ok'; }
  const notes = [];
  if (st.tax[view]) notes.push(`떼기 전 ${won(gross)} 기준`);
  if (st.size === 'unk' && res.extra && gap <= 0 && res.ge5 > gross) notes.push(`5인 이상 가게면 ${won(res.ge5 - gross)} 덜 받은 거예요`);
  sub.textContent = notes.join(' · ');
}

// ---- 더보기: 계산 내역 · 확인할 것 · 설정 ----
function warnList(res) {
  const out = [];
  if (view < st.pats[0].from.slice(0, 7)) out.push(`일 시작한 날(${st.pats[0].from}) 전 달이라 비어 있어요. 더 오래 일했다면 "시급·요일·시간 바꾸기"에서 시작한 날을 바꾸세요.`);
  if (res.unknownYear) out.push('이 달은 최저임금을 확인하지 못한 해예요. 입력한 시급 그대로 계산했어요.');
  if (res.minGap) out.push(`시급이 최저임금보다 낮아요. 최저시급으로 계산했고, 차액 ${won(res.minGap)}도 받아야 할 돈이에요.`);
  if (res.warns.length) {
    const ex = res.warns.slice(0, 3).map(w => `${+w.d.slice(5, 7)}/${+w.d.slice(8)}`).join(', ');
    out.push(`휴게가 법정 최소보다 짧은 날 ${res.warns.length}일 (${ex}${res.warns.length > 3 ? ' …' : ''}). 4시간 일하면 30분, 8시간이면 1시간 이상 쉬어야 해요. 돈 계산과는 별개예요${res.warns.every(w => w.four) ? '. 딱 4시간 근무는 본인이 원해서 안 쉬었다면 괜찮아요' : ''}.`);
  }
  if (st.size === 'unk' && res.extra) out.push(`가게 직원 수를 몰라서 5인 미만 기준이에요. 5인 이상이면 ${won(res.extra)} 더 받아야 해요 (합계 ${won(res.ge5)}). 아래 설정에서 고르세요.`);
  if (!st.bk && Object.keys(st.ov).length >= 3) out.push('아직 백업이 없어요. 폰을 바꾸면 기록이 사라지니 아래 "백업 파일 받기"를 눌러 두세요.');
  else if (st.bk && (Date.now() - pd(st.bk)) / 864e5 > 30) out.push('한 달 넘게 백업을 안 받았어요. 아래 "백업 파일 받기"를 눌러 두세요.');
  if (saveFailed) out.push('이 브라우저는 저장이 막혀 있어요 (사생활 모드?). 창을 닫으면 사라지니 백업 파일을 받아 두세요.');
  return out;
}
function drawMore(res) {
  const m = +view.slice(5);
  $('moreTitle').textContent = `${m}월 자세히`;
  const L = $('lines'); L.textContent = '';
  const line = (a, b, dim) => { const li = document.createElement('li'); if (dim) li.className = 'dim'; li.innerHTML = '<span></span><span></span>'; li.children[0].textContent = a; li.children[1].textContent = b; L.appendChild(li); };
  line(`기본급 (${hdec(res.workedMin)}시간)`, won(res.base));
  const jw = res.weeks.filter(w => w.inMonth && w.juhuMin).length;
  line(!st.irr && res.sched < JUHU_MIN_WEEK && !jw ? '주휴수당 (주 15시간 미만: 대상 아님)' : `주휴수당 (${jw}주${st.irr ? ', 4주 평균 추정' : ''})`, won(res.juhu));
  if (res.minGap) line('└ 이 중 최저시급과의 차액', won(res.minGap), true);
  const ex = st.size === 'ge5';
  if (res.extra || ex) {
    line(`야간 가산 (${hdec(res.nightMin)}시간 × 50%)`, ex ? won(res.night) : `(${won(res.night)})`, !ex);
    line(`연장 가산 (${hdec(res.otMin)}시간 × 50%)`, ex ? won(res.ot) : `(${won(res.ot)})`, !ex);
    line(`휴일 가산 (${hdec(res.holMin)}시간)`, ex ? won(res.hol) : `(${won(res.hol)})`, !ex);
  }
  line('합계 (세금 떼기 전)', won(res.total));
  const notes = [];
  if (st.size === 'ge5') notes.push('5인 이상 가게라서 밤·연장·휴일 가산(50%)을 넣었어요.');
  else if (res.extra) notes.push(`괄호 안 가산은 5인 이상 가게일 때만 받아요${st.size === 'lt5' ? ' (5인 미만은 근로기준법 제56조 미적용)' : ''}.`);
  const lastW = res.weeks[res.weeks.length - 1];
  if (lastW && !lastW.inMonth && lastW.juhuMin) notes.push(`마지막 주(${+lastW.mon.slice(5, 7)}/${+lastW.mon.slice(8)}~)는 일요일이 다음 달이라 그 주 주휴수당은 다음 달에 들어가요.`);
  if (st.size !== 'lt5' && res.weeks.some(w => w.inMonth && w.sched < WEEK_LIMIT && w.worked > w.sched)) notes.push('약정보다 더 일한 시간(주 40시간 이하)의 단시간근로자 가산은 법 원문을 확인 못 해 넣지 않았어요.');
  $('calcNote').textContent = notes.join(' ');
  const T = $('weeks');
  T.innerHTML = '<tr><th>주 (월~일)</th><th>일한 시간</th><th>주휴</th><th>주 40h 초과</th></tr>';
  for (const w of res.weeks) {
    const tr = document.createElement('tr');
    const cells = [`${+w.mon.slice(5, 7)}/${+w.mon.slice(8)}~${+w.sun.slice(5, 7)}/${+w.sun.slice(8)}${w.inMonth ? '' : ' (다음 달)'}`, hdec(w.worked) + 'h', w.juhuMin ? hdec(w.juhuMin) + 'h' + (w.est ? ' (추정)' : '') : '✕ ' + w.juhuWhy, w.weeklyOT ? hdec(w.weeklyOT) + 'h' : '-'];
    for (const c of cells) { const td = document.createElement('td'); td.textContent = c; tr.appendChild(td); }
    T.appendChild(tr);
  }
  const ws = warnList(res), W = $('warns'); W.textContent = '';
  for (const t of ws) { const li = document.createElement('li'); li.textContent = t; W.appendChild(li); }
  $('noWarn').hidden = ws.length > 0;
  $('warnLink').hidden = !ws.length;
  $('warnLink').textContent = `확인할 것 ${ws.length}개 →`;
  // 설정 요약
  const pat = latest(st), sched = weeklySched(st), days = ORDER.filter(i => pat[i]);
  const ts = days.map(i => `${DOW[i]} ${pat[i].s}~${pat[i].e}`).join(', ');
  $('setSum').textContent = `시급 ${st.wage.toLocaleString('ko-KR')}원 · ${st.irr ? '매주 다름' + (ts ? ` (고정 ${ts})` : '') : `${ts} · 주 ${hm(sched)}`} · ${st.pats[0].from}부터`;
  for (const r of document.querySelectorAll('input[name=size]')) r.checked = r.value === st.size;
  if (document.activeElement !== $('payday')) $('payday').value = st.payday || '';
  $('patHist').textContent = st.pats.length > 1 ? '시간 바뀐 날: ' + st.pats.slice(1).map(e => e.from).join(', ') : '';
}

function render() {
  show();
  if (screen === 'setup') return;
  const res = calcMonth(st, view);
  drawCal(res); drawPay(res); drawSel(); drawNag(); drawMore(res);
}
function openMore(focusWarn) {
  screen = 'more'; history.pushState({ more: 1 }, '', '#more'); render();
  if (focusWarn) $('warnHead').scrollIntoView(); else window.scrollTo(0, 0);
}
function leaveMore() { if (history.state && history.state.more) history.replaceState(null, '', location.pathname + location.search); }
window.addEventListener('popstate', () => { if (screen === 'more' && location.hash !== '#more') { screen = 'home'; render(); } });

// ---- 내보내기 ----
function download(name, text, type) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
const kindName = { pat: '근무', chg: '근무(시간 변경)', extra: '근무(대타·추가)', off: '쉼', abs: '결근' };
function basis(res) {
  const out = [
    `시급 ${st.wage.toLocaleString('ko-KR')}원 (최저임금 ${Object.entries(MIN_WAGE).map(([y, v]) => `${y}년 ${v.toLocaleString('ko-KR')}원`).join(', ')}; 낮으면 최저임금으로 계산)`,
    ...st.pats.map(e => `약정 근무 (${e.from}부터, 주 ${hm(Object.values(e.pat).reduce((t, p) => t + shiftMin(p.s, p.e, p.b).worked, 0))}): ${[1, 2, 3, 4, 5, 6, 0].filter(i => e.pat[i]).map(i => `${DOW[i]} ${e.pat[i].s}~${e.pat[i].e} 휴게${e.pat[i].b}분`).join(', ')}`),
    ...(st.irr ? ['근무표가 매주 달라 약정 시간을 모름: 주휴수당은 이 주까지 최근 4주 실제 근무시간 평균으로 추정 (결근 여부는 기록 안 됨, 개근으로 가정)'] : []),
    '주휴수당: 약정 주 15시간 이상이고 약정한 날 결근이 없는 주에 (약정 주 시간 ÷ 40 × 8시간, 최대 8시간) × 시급. 주는 월~일, 일요일이 속한 달에 넣음.',
    `사업장 규모: ${{ ge5: '상시 5명 이상', lt5: '상시 5명 미만 (가산수당 제외)', unk: '모름 (5명 미만 기준으로 합계, 5명 이상일 때 가산 별도 표시)' }[st.size]}`,
    '5인 이상 가산(근로기준법 제56조): 야간(22~06시) 50%, 1일 8시간·1주 40시간 넘는 연장 50%, 휴일 8시간까지 50%·넘으면 100%. 휴게는 낮·밤에 시간 비율로 나눠 뺌.',
  ];
  return out;
}
function sheetHTML(res) {
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const [y, m] = view.split('-');
  let h = `<h2>근무 기록표 ${y}년 ${+m}월</h2><p>작성: 알바 떼인 돈 장부 (본인 기록, ${ds(new Date())} 출력). 참고용 계산이며 법적 판단은 고용노동부 1350.</p><p>이름: ____________ 사업장 이름·주소: ______________________ 사장 이름·연락처: ______________ (인쇄 후 손으로 적기. 이 장부는 저장하지 않음)</p>`;
  h += '<table><tr><th>날짜</th><th>요일</th><th>구분</th><th>출근</th><th>퇴근</th><th>휴게(분)</th><th>근무시간</th><th>야간시간</th><th>휴일근무</th></tr>';
  for (const d of res.days) {
    const dow = DOW[pd(d.date).getDay()];
    h += `<tr><td>${d.date}</td><td>${dow}</td><td>${esc(kindName[d.kind])}</td><td>${d.s || ''}</td><td>${d.e || ''}</td><td>${d.s ? d.b : ''}</td><td>${d.s ? hdec(d.worked) : ''}</td><td>${d.s ? hdec(d.night) : ''}</td><td>${d.h ? 'O' : ''}</td></tr>`;
  }
  h += '</table><table><tr><th>주 (월~일)</th><th>일한 시간</th><th>주휴 시간</th><th>주 40시간 초과</th></tr>';
  for (const w of res.weeks) h += `<tr><td>${w.mon}~${w.sun}${w.inMonth ? '' : ' (다음 달 계산)'}</td><td>${hdec(w.worked)}</td><td>${w.juhuMin ? hdec(w.juhuMin) : '없음: ' + esc(w.juhuWhy)}</td><td>${hdec(w.weeklyOT)}</td></tr>`;
  h += `</table><p><b>받아야 할 돈(세전): ${won(res.total)}</b> = 기본급 ${won(res.base)} + 주휴 ${won(res.juhu)}${st.size === 'ge5' ? ` + 야간 ${won(res.night)} + 연장 ${won(res.ot)} + 휴일 ${won(res.hol)}` : ''}</p>`;
  if (st.size === 'unk' && res.extra) h += `<p>5명 이상 사업장이라면 가산 ${won(res.extra)} 추가 (합계 ${won(res.ge5)})</p>`;
  if (st.got[view]) h += `<p>실제 받은 돈: ${won(st.got[view])}${st.tax[view] ? ' (3.3% 공제 후 입금액)' : ''}</p>`;
  h += '<p><b>계산 근거</b></p>' + basis(res).map(t => `<p>· ${esc(t)}</p>`).join('');
  return h;
}
function csv(res) {
  const q = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const rows = [['날짜', '요일', '구분', '출근', '퇴근', '휴게(분)', '근무시간(h)', '야간시간(h)', '휴일근무']];
  for (const d of res.days) rows.push([d.date, DOW[pd(d.date).getDay()], kindName[d.kind], d.s || '', d.e || '', d.s ? d.b : '', d.s ? hdec(d.worked) : '', d.s ? hdec(d.night) : '', d.h ? 'O' : '']);
  rows.push([]); rows.push(['주 시작', '주 끝', '일한 시간(h)', '주휴 시간(h)', '주40h 초과(h)', '이 달 계산']);
  for (const w of res.weeks) rows.push([w.mon, w.sun, hdec(w.worked), w.juhuMin ? hdec(w.juhuMin) : '0 (' + w.juhuWhy + ')', hdec(w.weeklyOT), w.inMonth ? 'O' : '다음 달']);
  rows.push([]);
  rows.push(['기본급', res.base]); rows.push(['주휴수당', res.juhu]); rows.push(['야간 가산(5인 이상)', res.night]); rows.push(['연장 가산(5인 이상)', res.ot]); rows.push(['휴일 가산(5인 이상)', res.hol]);
  rows.push(['받아야 할 돈(세전, 설정 기준)', res.total]);
  if (st.got[view]) rows.push(['실제 받은 돈', st.got[view], st.tax[view] ? '3.3% 공제 후' : '']);
  rows.push([]); for (const t of basis(res)) rows.push(['근거', t]);
  rows.push(['주의', '참고용 계산. 정확한 판단은 고용노동부 1350']);
  return '﻿' + rows.map(r => r.map(q).join(',')).join('\r\n');
}

// ---- 이벤트 ----
for (const r of document.querySelectorAll('input[name=size]')) r.onchange = () => { st.size = r.value; save(); render(); };
$('payday').oninput = () => { st.payday = clean({ payday: $('payday').value }).payday; save(); render(); };
$('selBtn').onclick = () => { sel = sel ? null : new Set(); render(); };
$('selDone').onclick = () => { sel = null; render(); };
$('selOff').onclick = () => applySel(null);
$('selApply').onclick = () => {
  const s = $('selS').value, e = $('selE').value, b = brk($('selB').value);
  if (toMin(s) === null || toMin(e) === null) return say('출근·퇴근 시간을 넣어 주세요.', true);
  applySel({ s, e, b });
};
$('copyBtn').onclick = copyLastWeek;
$('nagCopy').onclick = copyLastWeek;
$('nagPick').onclick = () => { view = thisYM(); sel = new Set(); render(); };
$('prev').onclick = () => { const [y, m] = view.split('-').map(Number); view = ds(new Date(y, m - 2, 1)).slice(0, 7); render(); };
$('next').onclick = () => { const [y, m] = view.split('-').map(Number); view = ds(new Date(y, m, 1)).slice(0, 7); render(); };
$('got').oninput = () => { const v = clean({ got: { [view]: $('got').value } }).got[view]; if (v) st.got[view] = v; else delete st.got[view]; save(); drawDiff(calcMonth(st, view)); };
$('tax33').onchange = () => { if ($('tax33').checked) st.tax[view] = true; else delete st.tax[view]; save(); drawDiff(calcMonth(st, view)); };
$('moreBtn').onclick = () => openMore(false);
$('warnLink').onclick = () => openMore(true);
$('moreBack').onclick = () => { if (history.state && history.state.more) history.back(); else { screen = 'home'; render(); } };
$('redo').onclick = () => { leaveMore(); openSetup(); };
$('printBtn').onclick = () => { $('sheet').innerHTML = sheetHTML(calcMonth(st, view)); window.print(); };
$('csvBtn').onclick = () => { download(`근무기록_${view}.csv`, csv(calcMonth(st, view)), 'text/csv;charset=utf-8'); say('CSV를 받았어요. 엑셀·구글시트에서 열 수 있어요.'); };
$('bkBtn').onclick = () => { st.bk = ds(new Date()); save(); download(`알바장부_백업_${st.bk}.json`, JSON.stringify(st, null, 1), 'application/json'); render(); say('백업 파일을 받았어요. 카톡 나에게 보내기나 클라우드에 올려 두세요.'); };
$('rsBtn').onclick = () => $('rsFile').click();
$('rsFile').onchange = async () => {
  const f = $('rsFile').files[0]; $('rsFile').value = '';
  if (!f) return;
  if (f.size > 2e6) return say('파일이 너무 커요. 이 장부의 백업 파일이 맞나요?', true);
  try {
    const o = clean(JSON.parse(await f.text()));
    if (!o.wage && !Object.keys(latest(o)).length) return say('이 장부의 백업 파일이 아니에요.', true);
    if (!confirm(`백업(시급 ${o.wage.toLocaleString('ko-KR')}원, 근무 요일 ${Object.keys(latest(o)).length}개, 고친 날 ${Object.keys(o.ov).length}일)으로 지금 기록을 바꿀까요?`)) return;
    st = o; save();
    if (ready()) { render(); say('불러왔어요.'); } else { leaveMore(); openSetup(); }
  } catch (e) { say('파일을 읽지 못했어요. 이 장부의 백업 파일(.json)인지 확인해 주세요.', true); }
};
$('reset').onclick = () => { if (!confirm('이 기기에 저장된 시급·근무 패턴·고친 날을 전부 지울까요? 백업을 받아 두지 않았다면 되살릴 수 없어요.')) return; try { localStorage.removeItem(KEY); localStorage.removeItem(KEY + '-time-ok'); } catch (e) {} st = clean({}); sel = null; leaveMore(); openSetup(); };
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
// 앱으로 설치 (PWA): http(s)로 열렸을 때만. 파일로 바로 연 경우(file://)는 그냥 웹페이지로 동작한다.
if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) navigator.serviceWorker.register('sw.js').catch(() => {});
let installEv = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEv = e; $('installBtn').hidden = false; });
window.addEventListener('appinstalled', () => { $('installBtn').hidden = true; say('앱으로 설치했어요. 홈 화면 아이콘으로 여세요.'); });
$('installBtn').onclick = async () => { if (!installEv) return; installEv.prompt(); await installEv.userChoice.catch(() => {}); installEv = null; $('installBtn').hidden = true; };
bindTimes('dTUI', 'dS', 'dE', 'dB');
bindTimes('selTUI', 'selS', 'selE', 'selB');
if (location.hash === '#more') history.replaceState(null, '', location.pathname + location.search);
if (ready()) render(); else openSetup();
})();
