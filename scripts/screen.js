#!/usr/bin/env node
/* ⓒ 2026 아르비스 개발자 · ARVIS. All rights reserved. 무단 복제·수정·배포·유사 서비스 제작 및 AI 도구를 이용한 복제 금지 (LICENSE 참고) */
/* 종목 스크리닝: research.js(종목분석과 동일한 계산)로 종목별 3관점 단계를 계산해 stats.json 에 저장.
 * 사용: node scripts/screen.js [kr|us|all]   (환경변수 LIMIT=n 이면 시장별 n개만) */
const fs = require('fs');
const SaPro = require('../research.js');
const Pat = require('./pattern.js');
const MODE = process.argv[2] || 'all';
const LIMIT = +process.env.LIMIT || 0;
const H = { 'User-Agent': 'Mozilla/5.0' };
async function get(url, tries = 3) {
  let err;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: H, signal: AbortSignal.timeout(25000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) { err = e; await new Promise(r => setTimeout(r, 700 * (i + 1))); }
  }
  throw err;
}
const soft = u => get(u, 2).catch(() => null);
const N = s => { if (s == null) return NaN; const m = String(s).replace(/[,\s%+]/g, '').replace('−', '-').match(/-?\d+(?:\.\d+)?/); return m ? parseFloat(m[0]) : NaN; };

async function usIdx(sym) {
  let a = [];
  for (let p = 1; p <= 4; p++) {
    const j = await soft('https://api.stock.naver.com/index/' + sym + '/price?pageSize=60&page=' + p);
    if (!Array.isArray(j) || !j.length) break;
    a = a.concat(j.map(x => ({ d: String(x.localTradedAt || '').slice(0, 10), c: x.closePrice })));
  }
  return a;
}
let SYN = 0;   // 미국 오늘 봉 보완 개수(로그용)
async function one(us, id, usx) {
  const B = us ? 'https://api.stock.naver.com/stock/' + encodeURIComponent(id) : 'https://m.stock.naver.com/api/stock/' + encodeURIComponent(id);
  const [bs, it, p1, p2, p3, fa, fq, dc] = await Promise.all([
    soft(B + '/basic'), soft(B + '/integration'),
    soft(B + '/price?pageSize=60&page=1'), soft(B + '/price?pageSize=60&page=2'), soft(B + '/price?pageSize=60&page=3'),
    soft(B + '/finance/annual'), soft(B + '/finance/quarter'),
    us ? null : soft(B + '/disclosure?pageSize=12')]);
  const pages = [p1, p2, p3].filter(Array.isArray);
  if (!bs || pages.length < 2) return null;
  const ig = us ? { totalInfos: bs.stockItemTotalInfos || [], consensusInfo: (it && it.consensusInfo) || {} } : (it || {});
  /* 미국: 마감 10분 전에는 네이버 일봉에 '오늘' 봉이 아직 없어 하루 전 자료로 분석되던 문제 → 현재 시세로 오늘 봉을 만들어 맨 앞에 붙인다 */
  if (us) {
    try {
      const td = String(bs.localTradedAt || '').slice(0, 10), top = pages[0][0], lastD = top && String(top.localTradedAt || '').slice(0, 10);
      const px = N(bs.closePrice);
      if (td && lastD && td > lastD && px > 0) {
        const ti = {}; (ig.totalInfos || []).forEach(x => { ti[x.code] = x.value; });
        const pc = N(top.closePrice), op = N(ti.openPrice), hi = N(ti.highPrice), lo = N(ti.lowPrice), vo = N(ti.accumulatedTradingVolume);
        const o = op > 0 ? op : pc > 0 ? pc : px;
        SYN++;
        pages[0].unshift({ localTradedAt: td + 'T00:00:00', openPrice: String(o), highPrice: String(Math.max(hi > 0 ? hi : px, px, o)),
          lowPrice: String(Math.min(lo > 0 ? lo : px, px, o)), closePrice: String(px), accumulatedTradingVolume: String(vo > 0 ? Math.round(vo / 0.97) : (N(top.accumulatedTradingVolume) || 0)) });
      }
    } catch (e) {}
  }
  const out = SaPro.build({ us, price: N(bs.closePrice), totalInfos: ig.totalInfos || [], hist: pages, cons: ig.consensusInfo || {},
    deal: us ? [] : (ig.dealTrendInfos || []), annual: fa, quarter: fq,
    disc: Array.isArray(dc) ? dc : [], usx: us ? null : usx });
  const last = pages[0][0] && String(pages[0][0].localTradedAt || '').slice(0, 10);
  let gf = null;
  if (!us) { try { gf = gapFactors(bs, pages, (ig.dealTrendInfos || []), Array.isArray(dc) ? dc : []); } catch (e) { gf = null; } }
  let pt = null;
  if (!us) { try { pt = Pat.detect(pages); } catch (e) { pt = null; } }
  return { meta: out.meta, last, lead: out.lead, gf, pt };
}
async function pool(items, fn, n = 12) {
  const res = new Array(items.length); let i = 0, done = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) {
      const k = i++;
      try { res[k] = await fn(items[k]); } catch (e) { res[k] = null; }
      if (++done % 100 === 0) console.log(done + '/' + items.length);
    }
  }));
  return res;
}
/* 주도주 후보: 60일 수익률 상위 20% + 60일 고점 근접/돌파 + 이동평균 정배열 + 거래대금 상위 50% (과거 검증상 표본이 적고 기간별 편차가 커서 참고 표시) */
function leaders(vals) {
  const ok = vals.map((v, i) => [v, i]).filter(x => x[0] && x[0].lead && isFinite(x[0].lead.r60) && isFinite(x[0].lead.tv));
  const rank = (key) => { const a = ok.slice().sort((p, q) => p[0].lead[key] - q[0].lead[key]), r = {}; a.forEach((x, k) => r[x[1]] = k / Math.max(1, a.length - 1)); return r; };
  const r60 = rank('r60'), rtv = rank('tv'), res = {};
  ok.forEach(x => { const l = x[0].lead; res[x[1]] = (r60[x[1]] >= 0.8 && l.b60 && l.al === true && rtv[x[1]] >= 0.5) ? 1 : 0; });
  return res;
}
/* 오늘의 주도주 TOP10: 분석 대상 전체에서 '추세 지속 + 돈이 몰림 + 고점권' 순위 합산.
   점수 = 60일 수익률 순위 30% + 20일 수익률 순위 25% + 5일 평균 거래대금 순위 30% + 60일 고점 근접도 15%
   조건: 20일선 > 60일선(정배열 null 허용 시 20일 수익률 > 0), 5일 평균 거래대금 1,000억 이상, 60일 고점의 85% 이상 */
/* 주도주: 당일 등락률 반영(12/08) — 오늘 '그 종목 시장 지수보다 강하고(코스피 P·코스닥 Q) -3% 초과'인 종목만, 점수에 오늘 등락률 15% */
const LEAD_FLOOR = -3;
async function idxPct() {
  const one = async c => { const j = await soft('https://m.stock.naver.com/api/index/' + c + '/basic'); if (!j) return NaN;
    let r = N(j.fluctuationsRatio); const f = String(((j.compareToPreviousPrice || {}).name) || '').toUpperCase();
    if (isFinite(r) && (f === 'FALLING' || f === 'LOWER_LIMIT')) r = -Math.abs(r); return r; };
  return { P: await one('KOSPI'), Q: await one('KOSDAQ') };
}
function leadOkToday(pct, mk, IX) { const ix = IX ? IX[mk] : NaN; return pct > LEAD_FLOOR && (!isFinite(ix) || pct > ix); }
function lead10(u, vals, IX) {
  const pc = i => { const v = +u[i][3]; return isFinite(v) ? v : 0; };
  const ok = vals.map((v, i) => [v, i]).filter(x => { const l = x[0] && x[0].lead; return l && [l.r60, l.r20, l.tv5, l.hp].every(isFinite) && l.tv5 >= 1e11 && l.hp >= 0.85 && l.r20 > 0 && l.al !== false && leadOkToday(pc(x[1]), u[x[1]][2], IX); });
  if (!ok.length) return [];   /* 조건을 만족하는 종목이 10개 미만이면 있는 만큼만 */
  const rank = (f) => { const a = ok.slice().sort((p, q) => f(p[0].lead) - f(q[0].lead)), r = {}; a.forEach((x, k) => r[x[1]] = k / Math.max(1, a.length - 1)); return r; };
  const A = rank(l => l.r60), B = rank(l => l.r20), C = rank(l => l.tv5), D = rank(l => l.hp);
  const E = (() => { const a = ok.slice().sort((p, q) => pc(p[1]) - pc(q[1])), r = {}; a.forEach((x, k) => r[x[1]] = k / Math.max(1, a.length - 1)); return r; })();
  return ok.map(x => { const i = x[1], l = x[0].lead, sc = A[i] * 25 + B[i] * 20 + C[i] * 25 + D[i] * 15 + E[i] * 15;
    return [u[i][0], u[i][1], +sc.toFixed(1), +l.r5.toFixed(2), +l.r20.toFixed(2), +l.r60.toFixed(2), Math.round(l.tv5 / 1e8), +(l.hp * 100).toFixed(1), l.al === true ? 1 : 0, u[i][3]]; })
    .sort((p, q) => q[2] - p[2]).slice(0, 10);   /* [코드, 이름, 점수, 5일%, 20일%, 60일%, 5일평균 거래대금(억), 60일고점대비%, 정배열, 오늘등락%] */
}
/* 실시간 주도주용 기준값 저장: 최근 2세트 보관(장중엔 '오늘 이전' 기준을 써야 해서 15:10에 새로 만들어도 이전 것을 남긴다) */
function leadBase(u, vals) {
  const by = {};                                          // 기준일(마지막 봉 날짜)별로 묶기: nb(마지막 봉 포함) · nbp(마지막 봉 제외)
  vals.forEach((v, i) => { ['nb', 'nbp'].forEach(k => { const b = v && v.lead && v.lead[k]; if (!b || !b.d || !(b.t4 / 4 >= 2e10)) return;
    (by[b.d] = by[b.d] || []).push([u[i][0], u[i][1], b.c5, b.c20, b.c60, b.h59, Math.round(b.t4), +b.s19.toFixed(2), +b.s59.toFixed(2), +b.s119.toFixed(2), u[i][2] || '']); }); });
  const ds = Object.keys(by).filter(d => by[d].length >= 30).sort();   // 소수 종목만 있는 날짜(정지 종목 등)는 버림
  if (!ds.length) return;
  let o = { sets: [] }; try { o = JSON.parse(fs.readFileSync('lead_base.json', 'utf8')); if (!Array.isArray(o.sets)) o = { sets: [] }; } catch (e) {}
  ds.slice(-2).forEach(d => { o.sets = o.sets.filter(x => x.asof !== d).concat([{ asof: d, rows: by[d] }]); });
  o.sets = o.sets.sort((p, q) => p.asof < q.asof ? -1 : 1).slice(-2);
  fs.writeFileSync('lead_base.json', JSON.stringify(o)); console.log('주도주 기준값', ds.slice(-2).map(d => d + ':' + by[d].length).join(' '));
}
/* ---------- 실측 검증 장부: 단기(종가매수→익일 시가) 상위 단계 종목의 다음날 정규장 시가 갭을 자동 기록 ---------- */
async function sise(sym, from) {
  const t = await fetch('https://api.finance.naver.com/siseJson.naver?symbol=' + sym + '&requestType=1&startTime=' + from + '&endTime=' + new Date(Date.now() + 9 * 3600e3 + 864e5).toISOString().slice(0, 10).replace(/-/g, '') + '&timeframe=day',
    { headers: H, signal: AbortSignal.timeout(25000) }).then(r => r.text());
  return [...t.matchAll(/\["(\d{8})",\s*([\d.]+),\s*([\d.]+),\s*([\d.]+),\s*([\d.]+),\s*(\d+)/g)].map(m => ({ d: m[1], o: +m[2], c: +m[5] }));
}
/* 장부 잠금: 이미 기록된 날(asof)의 선정 목록은 그날 15:00~15:40(KST) 사이 실행만 다시 쓸 수 있다.
   늦게 도착한 예약·수동 재실행이 장 마감 후 자료로 전날 선정을 덮어써 정산이 어긋나던 문제(12/08 04:03) 방지 */
function dayLocked(L, asof) {
  if (!L.days.some(x => x.d === asof)) return false;
  const k = new Date(Date.now() + 9 * 3600e3).toISOString(), d = k.slice(0, 10), hm = k.slice(11, 16);
  return !(d === asof && hm >= '15:00' && hm < '15:40');
}
async function ledger(krRows, asof) {
  let L = { v: 1, days: [] };
  try { L = JSON.parse(fs.readFileSync('ledger.json', 'utf8')); } catch (e) {}
  const ds = asof.replace(/-/g, '');
  const picks = krRows.filter(r => r[3] >= 3).map(r => [r[0], r[1], r[3], r[4], r[5], r[12] || 0]);   /* [코드, 이름, 단계, 통과, 항목수, 주도주] */
  if (dayLocked(L, asof)) console.log('Overnight 장부', asof, '이미 기록됨 → 선정 목록 유지(덮어쓰지 않음)');
  else { L.days = L.days.filter(x => x.d !== asof); L.days.push({ d: asof, picks }); }
  await settleOV(L, asof);
  L.days.sort((p, q) => p.d < q.d ? -1 : 1); L.days = L.days.slice(-120);
  fs.writeFileSync('ledger.json', JSON.stringify(L));
  console.log('장부', L.days.length, '일, 정산', L.days.filter(x => x.res).length);
}
/* Overnight 장부 정산: 선정일 종가 → 다음 거래일 시가(09:00 이후면 바로 가능) */
/* KRX 정규장 종가·시가(분봉 기준). 네이버 일봉 종가는 NXT 애프터마켓 마감가, 일봉 시가는 NXT 프리마켓(08:00) 체결가가 섞여 틀릴 수 있다
   (12/04 신성에스티: KRX 종가 23,200 / 일봉 24,800). 정산은 반드시 이 값으로 한다. */
async function krxClose(c, d8) {
  const mj = await soft('https://api.stock.naver.com/chart/domestic/item/' + c + '/minute?startDateTime=' + d8 + '1500&endDateTime=' + d8 + '1530');
  const b = (Array.isArray(mj) ? mj : []).map(x => ({ t: String(x.localDateTime || '').slice(8, 12), c: N(x.currentPrice != null ? x.currentPrice : x.closePrice) })).filter(x => x.t <= '1530' && x.c > 0).sort((p, q) => p.t < q.t ? -1 : 1);
  return b.length ? b[b.length - 1].c : NaN;
}
async function krxOpen(c, d8) {
  const mj = await soft('https://api.stock.naver.com/chart/domestic/item/' + c + '/minute?startDateTime=' + d8 + '0900&endDateTime=' + d8 + '0901');
  const b = (Array.isArray(mj) ? mj : []).find(x => String(x.localDateTime || '').slice(8, 12) === '0900');
  return b && N(b.openPrice) > 0 ? N(b.openPrice) : NaN;
}
const KRX_FROM = '2026-12-01';   /* 이 날 이후 장부는 KRX 기준으로 다시 정산(일봉 기준으로 이미 정산된 것 포함) */
async function settleOV(L, asof) {
  for (const day of L.days) {
    if ((day.res && (day.krx || day.d < KRX_FROM)) || day.d >= asof) continue;
    const from = day.d.replace(/-/g, '');
    try {
      const rows = [];
      for (const p of day.picks) {
        const a = await sise(p[0], from), i = a.findIndex(x => x.d === from);
        if (i < 0 || !a[i + 1]) continue;
        const kc = await krxClose(p[0], from), ko = await krxOpen(p[0], a[i + 1].d);
        const cl = isFinite(kc) ? kc : a[i].c, op = isFinite(ko) ? ko : a[i + 1].o;
        rows.push([p[0], cl, op, +((op / cl - 1) * 100).toFixed(3), a[i + 1].d]);
      }
      if (!rows.length && day.picks.length) continue;
      const bm = {};
      for (const s of ['KOSPI', 'KOSDAQ']) { const a = await sise(s, from), i = a.findIndex(x => x.d === from); if (i >= 0 && a[i + 1]) bm[s] = +((a[i + 1].o / a[i].c - 1) * 100).toFixed(3); }
      day.res = { nd: rows[0] ? rows[0][4] : '', rows: rows.map(r => r.slice(0, 4)), bm }; day.krx = 1;
    } catch (e) { console.log('장부 정산 실패', day.d, e.message); }
  }
}
/* FT 진행 현황 */
function ftMeta() {
  const rd = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')).days || []; } catch (e) { return []; } };
  const ov = rd('ledger.json'), gp = rd('gap_ledger.json');
  return { need: 20, at: new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 19) + '+09:00',
    ov: { days: ov.length, settled: ov.filter(x => x.res).length }, gap: { days: gp.length, settled: gp.filter(x => x.res).length } };
}
const flat = m => m ? [m.lv, m.p, m.t] : [null, null, null];

/* ================= Gap Rise-Pre: 15:10 기준 다음날 갭상승 후보 =================
 * 당일 수급·거래량·거래대금·이슈 지속성 등을 점수화하고, 매일 장부(gap_ledger.json)에
 * 후보 전체의 요인값과 다음날 09:05 수익을 기록 → 쌓인 결과로 요인별 가중치를 자동 조정한다. */
const KST = () => new Date(Date.now() + 9 * 3600e3);
const ymd8 = d => d.toISOString().slice(0, 10).replace(/-/g, '');
const GW0 = { vr3: 2, vr2: 1, sd1: 2, sd3: 1, nw2: 1.5, nw3: 1, dpos: 1, hi20: 1.5, cs8: 1, up2: 0.5, g315: 1, lim: 1, tv300: 1 };
const GLBL = { vr3: '거래량 3배↑', vr2: '거래량 2배↑', sd1: '오늘 외인·기관 순매수', sd3: '3일 외인·기관 순매수', nw2: '이슈 2일 이상 지속', nw3: '뉴스 3건↑', dpos: '호재 공시', hi20: '20일 고점 돌파', cs8: '고가권 마감', up2: '2일 연속 상승', g315: '상승률 3~15%', lim: '상한가권', tv300: '거래대금 300억↑' };
function gapFactors(bs, pages, deal, disc) {
  const T = SaPro._t, H = T.series(pages), kD = KST().toISOString().slice(0, 10);
  if (H.length < 25) return null;
  const last = H[H.length - 1];
  if (last.d !== kD) return null;                                  // 오늘 봉이 없으면(휴장·정지) 제외
  const P = N(bs.closePrice), prev = H[H.length - 2];
  if (!(P > 0) || !(prev && prev.c > 0)) return null;
  const g = (P / prev.c - 1) * 100;
  let vol = N(bs.accumulatedTradingVolume);
  if (!(vol > 0)) vol = last.v;                                     // basic에 거래량이 없으면 오늘 일봉 거래량(과거 봉과 같은 기준)
  vol = vol / 0.95;                                                 // 15:10 시점 ≈ 하루 거래량의 95%
  const past = H.slice(-21, -1), av = past.reduce((s, x) => s + (x.v || 0), 0) / past.length;
  const vr = av > 0 ? vol / av : NaN, tv = vol * P / 1e8;
  const hi = Math.max(last.h || P, P), lo = Math.min(last.l || P, P), cs = hi > lo ? (P - lo) / (hi - lo) : 1;
  const c5 = H.slice(-5, -1).map(x => x.c).concat([P]), m5 = c5.reduce((s, x) => s + x, 0) / 5;
  const hi20 = Math.max.apply(null, past.map(x => x.h || x.c));
  const up2 = prev.c > (H[H.length - 3] || prev).c && g > 0;
  /* ⚠️ 주목 상황(12/08 기록, 규칙 아님): 이틀 연속 강세(주도주 역할) 뒤 3일차 급등 → 4일차 급락 사례(지니언스 12/03~12/07: 3일차 +29% → 다음 날 갭 -4.95%, 09:10 -9.9%).
     선정에서 빼지 않고 표시·장부 기록만 해서 다음 날 결과를 따로 집계한다 */
  const p2 = H[H.length - 3], p3 = H[H.length - 4];
  const g1 = p2 && p2.c > 0 ? (prev.c / p2.c - 1) * 100 : 0, g2 = p3 && p3.c > 0 && p2 ? (p2.c / p3.c - 1) * 100 : 0;
  const hot3 = g >= 15 && g1 > 0 && g2 > 0 && g1 + g2 >= 5;
  /* 과열 제외(12/09): 이틀 연속 급등(오늘·어제 모두 +15%↑) · 이틀 합계 +40%↑ · 오늘 +15%↑ 이면서 10일 저점 대비 +60%↑
     → 다음 날 갭하락이 잦음(12/08 이글루·휴네시온·에스피소프트 모두 이틀 +20%대 연속 상승 뒤 다음 날 하락) */
  const mn10 = Math.min.apply(null, H.slice(-11, -1).map(x => x.c).filter(v => v > 0)), r10 = mn10 > 0 ? (P / mn10 - 1) * 100 : 0;
  const oh = (g >= 15 && g1 >= 15) || g + g1 >= 40 || (g >= 15 && r10 >= 60);
  const dz = deal.map(x => ({ d: String(x.bizdate || ''), fi: N(x.foreignerPureBuyQuant) + N(x.organPureBuyQuant) })).filter(x => isFinite(x.fi));
  const today8 = kD.replace(/-/g, ''), dt = dz.find(x => x.d === today8), d3 = dz.slice(0, 3).reduce((s, x) => s + x.fi, 0);
  const since = ymd8(new Date(Date.now() + 9 * 3600e3 - 3 * 864e5));
  const dr = disc.filter(x => String(x.datetime || '').replace(/\D/g, '').slice(0, 8) >= since).map(x => T.discClass(x.title));
  return { g, vr, tv, cs, P, ab5: P > m5, hi20: P >= hi20, up2, hot3, oh, r10: +r10.toFixed(1), g1: +g1.toFixed(2), g2: +g2.toFixed(2), sdT: dt ? dt.fi : null, sd3: d3, sev: dr.includes('sev'), pos: dr.includes('pos') };
}
function gapFlags(f) {
  return { vr3: f.vr >= 3, vr2: f.vr >= 2 && f.vr < 3, sd1: f.sdT != null && f.sdT > 0, sd3: f.sd3 > 0, nw2: f.nd >= 2, nw3: f.nn >= 3, dpos: !!f.pos,
    hi20: !!f.hi20, cs8: f.cs >= 0.8, up2: !!f.up2, g315: f.g >= 3 && f.g <= 15, lim: f.g >= 25, tv300: f.tv >= 300 };
}
async function newsInfo(code) {
  const j = await soft('https://m.stock.naver.com/api/news/stock/' + code + '?pageSize=15&page=1');
  let it = []; (Array.isArray(j) ? j : []).forEach(x => { if (x && Array.isArray(x.items)) it = it.concat(x.items); else if (x) it.push(x); });
  const since = ymd8(new Date(Date.now() + 9 * 3600e3 - 2 * 864e5)), days = new Set(); let n = 0;
  it.forEach(x => { const d = String(x.datetime || '').replace(/\D/g, '').slice(0, 8); if (d && d >= since) { n++; days.add(d); } });
  return { nn: n, nd: days.size };
}
function loadGL() { try { const L = JSON.parse(fs.readFileSync('gap_ledger.json', 'utf8')); if (L && Array.isArray(L.days)) return L; } catch (e) {} return { v: 1, w: null, days: [] }; }
/* 쌓인 결과로 가중치 조정: 요인이 있을 때와 없을 때 '다음 날 시가 갭(%)' 평균 차이만큼 기본 가중치를 0.3~2배로.
   Gap Rise-Pre 의 목적은 '갭상승 출발'이므로 시가 이후(09:05 등) 하락은 선정 기준 평가에 반영하지 않는다(사용자 결정 12/07). */
function learnW(L) {
  const all = []; L.days.forEach(d => { if (d.res) d.cand.forEach(c => { const r = d.res[c[0]]; if (r && isFinite(r[0])) all.push({ fl: c[3], r: r[0] }); }); });
  const w = Object.assign({}, GW0), info = {};
  if (all.length < 40) return { w, n: all.length, learned: false, info };
  for (const k of Object.keys(GW0)) {
    const t = all.filter(x => x.fl.includes(k)).map(x => x.r), f = all.filter(x => !x.fl.includes(k)).map(x => x.r);
    if (t.length < 10 || f.length < 10) continue;
    const mt = t.reduce((s, x) => s + x, 0) / t.length, mf = f.reduce((s, x) => s + x, 0) / f.length;
    w[k] = +(GW0[k] * Math.min(2, Math.max(0.3, 1 + (mt - mf)))).toFixed(2); info[k] = [t.length, +mt.toFixed(2), +mf.toFixed(2)];
  }
  return { w, n: all.length, learned: true, info };
}
/* 자동매도(손절) 가정: 매수가 대비 SL% 에 닿으면 그 가격에 매도, 시가가 이미 그 아래면 시가에 매도, 안 닿으면 09:10 가격 */
function stopSell(open, m10, SL, p910) {
  if (open == null) return null;
  if (open <= SL) return { r: open, t: '0900', hit: 1 };
  for (const b of m10 || []) if (b[2] != null && b[2] <= SL) return { r: SL, t: b[0], hit: 1 };
  return p910 == null ? null : { r: p910, t: '0910', hit: 0 };
}
async function settleGL(L, asof) {
  /* NXT 프리마켓 08:10 가격(quotes 루프가 08:10~08:30에 기록, data 브랜치 pre810.json) */
  const PRE = (await soft('https://raw.githubusercontent.com/cocok6666-ai/stock/data/pre810.json?_=' + Date.now())) || {};
  for (const day of L.days) {
    /* m10: 09:00~09:10 고·저 + 09:10 매도 + NXT 08:10 기록이 들어간 정산(12/08 추가). 없는 최근 정산은 한 번 다시 */
    if ((day.res && ((day.krx && day.m10 >= 2) || day.d < KRX_FROM)) || day.d >= asof) continue;
    const from = day.d.replace(/-/g, ''), res = {}; let nd = '';
    const list = day.cand.slice(); (day.on3 || []).forEach(c => { if (!list.some(x => x[0] === c)) list.push([c]); });
    for (const c of list) {
      try {
        const a = await sise(c[0], from), i = a.findIndex(x => x.d === from);
        if (i < 0 || !a[i + 1]) continue;
        const kc = await krxClose(c[0], from), close = isFinite(kc) ? kc : a[i].c, d1 = a[i + 1].d; nd = d1;
        const mj = await soft('https://api.stock.naver.com/chart/domestic/item/' + c[0] + '/minute?startDateTime=' + d1 + '0900&endDateTime=' + d1 + '0910');
        const bars = (Array.isArray(mj) ? mj : []).map(x => { const cc = N(x.currentPrice != null ? x.currentPrice : x.closePrice), oo = N(x.openPrice);
          return { t: String(x.localDateTime || '').slice(8, 12), o: oo, c: cc, h: N(x.highPrice) || Math.max(oo || 0, cc || 0), l: N(x.lowPrice) || Math.min(oo || cc, cc || oo) }; }).sort((p, q) => p.t < q.t ? -1 : 1);
        const at = t => { const b = bars.find(x => x.t === t), bp = bars.filter(x => x.t < t).pop(); return b && b.o > 0 ? b.o : bp && bp.c > 0 ? bp.c : NaN; };
        const b0 = bars.find(x => x.t === '0900');
        const op = b0 && b0.o > 0 ? b0.o : a[i + 1].o, p5 = at('0905'), p10 = at('0910');
        const P = v => isFinite(v) && v > 0 ? +((v / close - 1) * 100).toFixed(2) : null;
        /* 장 시작 10분(09:00~09:09 봉) 최고·최저와 그 시각 */
        const w = bars.filter(x => x.t >= '0900' && x.t < '0910' && x.h > 0 && x.l > 0);
        let hi = null, lo = null; w.forEach(x => { if (!hi || x.h > hi.h) hi = x; if (!lo || x.l < lo.l) lo = x; });
        const pd = (PRE.days || {})[d1.slice(0, 4) + '-' + d1.slice(4, 6) + '-' + d1.slice(6)] || {}, n8 = pd.px || {}, n5 = pd.px5 || {};
        const n810 = n8[c[0]] ? n8[c[0]][0] : NaN, n805 = n5[c[0]] ? n5[c[0]][0] : NaN;
        /* 10분 동안 분봉 전부 기록(손절선에 걸린 뒤에도 09:10까지): [시각, 고, 저, 종] (%, 매수가 대비) — 손절선 조정 분석용 */
        const m10 = w.map(x => [x.t, P(x.h), P(x.l), P(x.c)]);
        const sl = stopSell(P(op), m10, -2, P(p10));
        /* [갭, 09:05, 매수가, 09:05가, 09:10, 10분 최고, 10분 최저, NXT 08:10, 최고 시각, 최저 시각, 10분 분봉, -2% 자동매도 결과{r,t}] */
        res[c[0]] = [+((op / close - 1) * 100).toFixed(2), P(p5), close, isFinite(p5) ? p5 : null, P(p10), hi ? P(hi.h) : null, lo ? P(lo.l) : null, P(n810), hi ? hi.t : null, lo ? lo.t : null, m10, sl, P(n805)];
      } catch (e) {}
    }
    if (Object.keys(res).length) { day.res = res; day.nd = nd; day.krx = 1; day.m10 = 2; }
  }
}
function glSummary(L) {
  const FEE = 0.25, r = []; let days = 0;
  L.days.forEach(d => { if (!d.res) return; let any = false; d.picks.forEach(c => { const x = d.res[c]; if (x && x[1] != null) { r.push(x); any = true; } }); if (any) days++; });
  if (!r.length) return { days: 0, n: 0 };
  const win = r.filter(x => x[1] > FEE).length, avg = r.reduce((s, x) => s + x[1], 0) / r.length, gu = r.filter(x => x[0] > 0).length, gavg = r.reduce((s, x) => s + x[0], 0) / r.length;
  const out = { days, n: r.length, win: +(win / r.length * 100).toFixed(1), avg: +avg.toFixed(2), gapUp: +(gu / r.length * 100).toFixed(1), gapAvg: +gavg.toFixed(2), fee: FEE };
  /* 비교: ♥(Overnight 자동 5 ∩ Gap Rise-Pre) / Gap Rise-Pre만 / Overnight 자동 3만 — 09:05 매도 기준 */
  const G = { hb: [], gap: [], on: [] };
  L.days.forEach(d => { if (!d.res || !d.on3) return; const hb = new Set(d.hb || []);
    d.picks.forEach(c => { const x = d.res[c]; if (x && x[1] != null) (hb.has(c) ? G.hb : G.gap).push(x); });
    d.on3.forEach(c => { const x = d.res[c]; if (x && x[1] != null && !hb.has(c)) G.on.push(x); }); });
  const st = a => a.length ? { n: a.length, win: +(a.filter(x => x[1] > FEE).length / a.length * 100).toFixed(1), avg: +(a.reduce((s, x) => s + x[1], 0) / a.length).toFixed(2), gap: +(a.reduce((s, x) => s + x[0], 0) / a.length).toFixed(2), gu: +(a.filter(x => x[0] > 0).length / a.length * 100).toFixed(1) } : { n: 0 };
  out.cmp = { hb: st(G.hb), gap: st(G.gap), on: st(G.on) };
  /* 실제로 그날 B가 고른 종목의 성적(A와 같은 기간 비교) */
  const BA = [], BB = [];
  L.days.forEach(d => { if (!d.res || !d.picksB) return; d.picks.forEach(c => { const x = d.res[c]; if (x && x[1] != null) BA.push(x); }); d.picksB.forEach(c => { const x = d.res[c]; if (x && x[1] != null) BB.push(x); }); });
  out.ab = { a: st(BA), b: st(BB) };
  /* ⚠️ 주목 상황: 2일 강세 뒤 3일차 급등(hot3) 후보의 다음 날 성적 vs 나머지 후보 — 표본이 쌓이면 선정 기준에 넣을지 판단 */
  const HT = [], HR = [], HC = [];
  L.days.forEach(d => { if (!d.res) return; (d.cand || []).forEach(c => { const x = d.res[c[0]]; if (!x || x[1] == null) return; if (c[7]) { HT.push(x); HC.push({ d: d.d, n: c[1], g: c[4], gap: x[0], s910: x[4] }); } else HR.push(x); }); });
  out.hot = { hot: st(HT), rest: st(HR), cases: HC.slice(-8) };
  /* 장 시작 10분 고·저 통계 + 매도 시점 비교(NXT 08:10 / 09:05 / 09:10) — 기준 A 선정 종목, 매수가(KRX 종가) 대비 % */
  const M = []; L.days.forEach(d => { if (!d.res) return; d.picks.forEach(c => { const x = d.res[c]; if (x && x[5] != null && x[6] != null) M.push(x); }); });
  if (M.length) {
    const q = (a, p) => { const b = a.slice().sort((x, y) => x - y); const k = (b.length - 1) * p, f = Math.floor(k); return +(b[f] + (b[Math.min(b.length - 1, f + 1)] - b[f]) * (k - f)).toFixed(2); };
    const hi = M.map(x => x[5]), lo = M.map(x => x[6]), dd = M.map(x => +(x[6] - x[0]).toFixed(2));   // dd: 시가 대비 10분 내 최대 하락
    const mean = a => +(a.reduce((s, v) => s + v, 0) / a.length).toFixed(2);
    const sel = k => { const v = M.map(x => x[k]).filter(v => v != null); return v.length ? { n: v.length, avg: mean(v), win: +(v.filter(z => z > FEE).length / v.length * 100).toFixed(1) } : { n: 0 }; };
    out.m10 = { n: M.length, hi: { avg: mean(hi), p25: q(hi, .25), p50: q(hi, .5), p75: q(hi, .75) }, lo: { avg: mean(lo), p25: q(lo, .25), p50: q(lo, .5), p75: q(lo, .75) },
      dd: { avg: mean(dd), p50: q(dd, .5), p25: q(dd, .25) }, upFirst: +(M.filter(x => x[8] && x[9] && x[8] < x[9]).length / M.length * 100).toFixed(0),
      sell: { n805: sel(12), n810: sel(7), s905: sel(1), s910: sel(4), open: sel(0) } };
    /* 손절선(자동매도) 비교: 기준 -2%로 정산하되, 손절에 걸린 뒤 다시 오른 사례를 세어 더 낮은 손절선이 나은지 본다 */
    const MB = M.filter(x => Array.isArray(x[10]) && x[10].length);
    if (MB.length) {
      const grid = [-1, -1.5, -2, -2.5, -3, -4, -5].map(SL => { const v = MB.map(x => stopSell(x[0], x[10], SL, x[4])).filter(Boolean);
        return { sl: SL, n: v.length, hit: +(v.filter(z => z.hit).length / v.length * 100).toFixed(0), avg: mean(v.map(z => z.r)), win: +(v.filter(z => z.r > FEE).length / v.length * 100).toFixed(1) }; });
      /* -2%에 걸린 종목 중, 걸린 뒤 10분 안에 다시 매수가 위로(또는 09:10에 손절가보다 위) 올라온 사례 */
      const hit2 = MB.map(x => ({ x, s: stopSell(x[0], x[10], -2, x[4]) })).filter(o => o.s && o.s.hit);
      const back = hit2.filter(o => { const after = o.x[10].filter(b => b[0] > o.s.t); return after.some(b => b[1] != null && b[1] > 0); }).length;
      const above = hit2.filter(o => o.x[4] != null && o.x[4] > -2).length;
      const best = grid.slice().sort((a, b) => b.avg - a.avg)[0];
      out.stop = { base: -2, grid, n: MB.length, hit2: hit2.length, back, above, best: best.sl };
    }
  }
  /* 날짜별 실제 갭상승 출발 비율 추이(진화 기준 B vs 고정 A) — 목표 100% */
  out.tr = L.days.filter(d => d.res).slice(-15).map(d => { const q = a => { const v = a.map(c => d.res[c]).filter(x => x && isFinite(x[0])); return v.length ? [+(v.filter(x => x[0] > 0).length / v.length * 100).toFixed(0), v.length] : null; };
    return { d: d.d, a: q(d.picks || []), b: d.picksB ? q(d.picksB) : null, g: d.genB || 0 }; });
  return out;
}
/* ===== 기준 A(고정) · 기준 B(매일 자동 개선) =====
 * 장부에 남은 후보 전체(조건값·09:05 결과)에 여러 조합을 다시 적용해 성적이 가장 좋은 조합을 B로 정한다.
 * A는 20일 Forward Test 동안 고정. B가 며칠 연속 앞서면 A로 승격(사람이 결정). */
const RULE_A = { gMin: 2, gMax: 99, vrMin: 1.5, tvMin: 50, need: [], ex: [], sMin: 40, top: 10 };
function ruleDesc(R) {
  const p = [];
  p.push('등락 ' + R.gMin + (R.gMax >= 99 ? '%↑' : '~' + R.gMax + '%'));
  if (R.vrMin > 1.5) p.push('거래량 ' + R.vrMin + '배↑');
  if (R.tvMin > 50) p.push('대금 ' + R.tvMin + '억↑');
  R.need.forEach(k => p.push('필수 ' + (GLBL[k] || k)));
  R.ex.forEach(k => p.push('제외 ' + (GLBL[k] || k)));
  if (R.sMin) p.push('점수 ' + R.sMin + '↑');
  p.push('상위 ' + R.top);
  return p.join(' · ');
}
function rulePick(R, cand) {   // cand: [code,name,score,flags,g,vr,tv]
  return cand.filter(c => c[4] >= R.gMin && c[4] <= R.gMax && c[5] >= R.vrMin && c[6] >= R.tvMin && c[2] >= R.sMin
    && R.need.every(k => c[3].includes(k)) && !R.ex.some(k => c[3].includes(k)))
    .sort((p, q) => q[2] - p[2] || q[5] - p[5]).slice(0, R.top).map(c => c[0]);
}
function ruleBT(R, L) {   // 장부 전체에 규칙 적용 → 다음 날 시가 갭(%) · 갭상승 출발 비율(win). 09:05 는 참고(r905)
  const v = [], v5 = []; let days = 0;
  L.days.forEach(d => { if (!d.res) return; days++; rulePick(R, d.cand).forEach(c => { const x = d.res[c]; if (x && isFinite(x[0])) { v.push(x[0]); if (x[1] != null) v5.push(x[1]); } }); });
  if (!v.length) return { days, n: 0 };
  return { days, n: v.length, avg: +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(2), win: +(v.filter(x => x > 0).length / v.length * 100).toFixed(1),
    r905: v5.length ? +(v5.reduce((a, b) => a + b, 0) / v5.length).toFixed(2) : null, m: 'gap' };
}
/* ===== 진화(세대) 방식: 목표 = 선정 종목 다음 날 100% 갭상승 출발 =====
 * 평가 점수 = 갭상승 비율을 표본 수로 보정한 값(소표본은 전체 후보 평균 쪽으로 당김, M=8) + 평균 갭 0.5배 보조.
 * 현재 B보다 2점 이상 좋을 때만 다음 세대로 교체(우연한 하루치 결과로 기준이 흔들리지 않게). */
function tuneB(L) {
  const btA = ruleBT(RULE_A, L), days = btA.days;
  const allG = []; L.days.forEach(d => { if (d.res) d.cand.forEach(c => { const x = d.res[c[0]]; if (x && isFinite(x[0])) allG.push(x[0]); }); });
  const p0 = allG.length ? allG.filter(x => x > 0).length / allG.length : 0.5, M = 8;
  const score = bt => bt && bt.n ? ((bt.win / 100 * bt.n + p0 * M) / (bt.n + M)) * 100 + Math.max(-5, Math.min(5, bt.avg)) * 0.5 : -1e9;
  let best = null;
  for (const gMin of [2, 3, 5]) for (const gMax of [15, 20, 99]) for (const vrMin of [1.5, 2, 3, 5]) for (const tvMin of [50, 100, 300])
  for (const need of [[], ['sd3'], ['sd1'], ['nw2'], ['hi20'], ['cs8'], ['up2'], ['dpos'], ['sd3', 'cs8']]) for (const ex of [[], ['lim']]) for (const sMin of [0, 40, 55]) for (const top of [3, 5, 10]) {
    if (gMin >= gMax) continue;
    const R = { gMin, gMax, vrMin, tvMin, need, ex, sMin, top }, bt = ruleBT(R, L);
    if (!bt.n || bt.n < Math.max(5, days * 2)) continue;     // 하루 평균 2종목 이상 고르는 규칙만
    const sc = score(bt);
    if (!best || sc > best.sc) best = { R, bt, sc };
  }
  const prev = (() => { try { return JSON.parse(fs.readFileSync('gap_rules.json', 'utf8')); } catch (e) { return {}; } })();
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const E = prev.evo || { gen: 0, hist: [] };
  const curR = prev.B && prev.B.gMin != null ? { gMin: prev.B.gMin, gMax: prev.B.gMax, vrMin: prev.B.vrMin, tvMin: prev.B.tvMin, need: prev.B.need || [], ex: prev.B.ex || [], sMin: prev.B.sMin, top: prev.B.top } : null;
  const curBt = curR ? ruleBT(curR, L) : null, curSc = score(curBt);
  let B, bt, changed = false;
  if (best && (!curR || E.gen === 0 || best.sc >= curSc + 2)) { B = best.R; bt = best.bt; changed = !curR || ruleDesc(B) !== ruleDesc(curR); }
  else if (curR) { B = curR; bt = curBt; }
  else { B = RULE_A; bt = btA; }
  if (changed) E.gen = (E.gen || 0) + 1;
  const rec = { d: today, days, p0: +(p0 * 100).toFixed(1), cur: curBt && curBt.n ? [curBt.win, curBt.n, +curSc.toFixed(1)] : null };
  if (changed) rec.new = [bt.win, bt.n, +score(bt).toFixed(1)], rec.gen = E.gen;
  const old = (E.hist || []).find(x => x.d === today);
  if (old && old.new && !rec.new) { rec.new = old.new; rec.gen = old.gen; }      // 같은 날 다시 돌려도 그날의 세대 교체 기록은 유지
  E.hist = (E.hist || []).filter(x => x.d !== today).concat([rec]).slice(-30);
  const out = { evo: E, A: Object.assign({ desc: ruleDesc(RULE_A) }, RULE_A), btA,
    B: Object.assign({ desc: ruleDesc(B), at: new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' '), days, gen: E.gen }, B), btB: bt,
    why: best ? '장부 ' + days + '일치 후보 전체에 조합 ' + 'grid' + '을 다시 적용해 다음 날 갭상승 출발 비율(표본 보정)이 가장 높은 조합 — 기존보다 2점 이상 좋을 때만 세대 교체' : '정산 자료 부족 → A와 동일',
    log: (prev.log || []).concat([{ at: new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16), B: ruleDesc(B), btB: bt, btA }]).slice(-40) };
  out.why = out.why.replace('조합 grid을', '약 3만 개 조합을');
  fs.writeFileSync('gap_rules.json', JSON.stringify(out));
  console.log('기준 B 조정', out.B.desc, JSON.stringify(bt), 'vs A', JSON.stringify(btA));
  return out;
}
function loadRules() { try { return JSON.parse(fs.readFileSync('gap_rules.json', 'utf8')); } catch (e) { return null; } }
async function gapRise(u, r, asof, kr) {
  const L = loadGL(), lw = learnW(L), W = lw.w, MAX = Object.values(W).reduce((s, x) => s + x, 0);
  let base = [];
  u.forEach((x, i) => { const v = r[i], f = v && v.gf; if (!f) return;
    if (f.g >= 2 && f.tv >= 50 && f.vr >= 1.5 && f.ab5 && !f.sev && f.cs >= 0.5) base.push({ c: x[0], n: x[1], f }); });
  { const gs = r.filter(v => v && v.gf).map(v => v.gf);
    console.log('Gap 진단: 요인계산', gs.length, '/ 상승2%↑', gs.filter(f => f.g >= 2).length, '/ 대금50억↑', gs.filter(f => f.g >= 2 && f.tv >= 50).length,
      '/ 거래량1.5배↑', gs.filter(f => f.g >= 2 && f.tv >= 50 && f.vr >= 1.5).length, '/ 5일선↑', gs.filter(f => f.g >= 2 && f.tv >= 50 && f.vr >= 1.5 && f.ab5).length,
      '/ 고가권', base.length, '예시', JSON.stringify(gs[0] || null)); }
  base.forEach(b => { b.pre = gapFlags(Object.assign({ nn: 0, nd: 0 }, b.f)); b.s0 = Object.keys(W).reduce((s, k) => s + (b.pre[k] ? W[k] : 0), 0); });
  base.sort((p, q) => q.s0 - p.s0); base = base.slice(0, 40);
  await pool(base, async b => { Object.assign(b.f, await newsInfo(b.c)); }, 8);
  base.forEach(b => { b.fl = Object.keys(W).filter(k => gapFlags(b.f)[k]); b.s = Math.round(b.fl.reduce((s, k) => s + W[k], 0) / MAX * 100); });
  base.sort((p, q) => q.s - p.s || q.f.vr - p.f.vr);
  const picks = base.filter(b => b.s >= 40 && !b.f.oh).slice(0, 10);   /* 과열(oh) 종목은 선정 제외 — 후보 장부에는 표시해 결과를 계속 집계 */
  const OH = {}; u.forEach((x, i) => { const f = r[i] && r[i].gf; if (f && f.oh) OH[x[0]] = 1; });
  /* Overnight 자동 5종목(앱 시뮬레이터와 같은 순서: 단기 단계 → 통과 비율 → 이름) */
  const on3 = (kr || []).filter(x => x[3] != null && !OH[x[0]]).map(x => ({ c: x[0], n: x[1], lv: x[3], r: x[5] ? x[4] / x[5] : 0 }))
    .sort((p, q) => q.lv - p.lv || q.r - p.r || (p.n < q.n ? -1 : 1)).slice(0, 5).map(x => x.c);
  const hb = picks.map(b => b.c).filter(c => on3.includes(c));
  /* 기준 B(실험): 같은 후보에 B 규칙 적용 */
  let RB = loadRules(); if (!RB || String(RB.B && RB.B.at || '').slice(0, 10) < asof) { try { RB = tuneB(L); } catch (e) { RB = RB || null; } }
  const candRows = base.map(b => [b.c, b.n, b.s, b.fl, +b.f.g.toFixed(2), +b.f.vr.toFixed(1), Math.round(b.f.tv), b.f.hot3 ? 1 : 0, b.f.oh ? 1 : 0]);
  const pickB = RB ? rulePick(RB.B, candRows.filter(x => !x[8])) : [];
  /* 장부: 후보 전체(최대 40) 요인 기록 + 지난 후보 정산 */
  if (dayLocked(L, asof)) console.log('Gap 장부', asof, '이미 기록됨 → 선정 목록 유지(덮어쓰지 않음)');
  else {
    L.days = L.days.filter(d => d.d !== asof);
    L.days.push({ d: asof, on3, hb, picks: picks.map(b => b.c), picksB: pickB, ruleB: RB ? RB.B.desc : '', genB: RB && RB.evo ? RB.evo.gen : 0, cand: candRows });
  }
  try { await settleGL(L, asof); } catch (e) { console.log('갭 장부 정산 실패', e.message); }
  L.days.sort((p, q) => p.d < q.d ? -1 : 1); L.days = L.days.slice(-90); L.w = lw;
  fs.writeFileSync('gap_ledger.json', JSON.stringify(L));
  const sm = glSummary(L);
  console.log('Gap Rise-Pre', picks.length, '/', base.length, '장부', L.days.length, '일', JSON.stringify(sm));
  const bm = {}; base.forEach(b => { bm[b.c] = b; });
  return { asof, n: picks.length, oh: Object.keys(OH), learned: lw.learned, ln: lw.n, hit: sm, lbl: GLBL,
    b: RB ? { desc: RB.B.desc, at: RB.B.at, why: RB.why, bt: RB.btB, btA: RB.btA, evo: RB.evo, rows: pickB.map(c => { const b = bm[c]; return [b.c, b.n, +b.f.g.toFixed(2), b.s, b.fl, +b.f.vr.toFixed(1), Math.round(b.f.tv), b.f.hot3 ? 1 : 0]; }) } : null,
    rows: picks.map(b => [b.c, b.n, +b.f.g.toFixed(2), b.s, b.fl, +b.f.vr.toFixed(1), Math.round(b.f.tv), b.f.hot3 ? 1 : 0]) };
}

/* ---------- 상승 전환 차트 패턴(이중바닥·역헤드앤숄더·하락쐐기·골든크로스) — 12/09 ----------
   rows: [코드, 이름, 시장, 패턴, 단계, 돌파선, 돌파선 대비%, 거래량 배수, 오늘%, 근거 좌표] — 포착(go)·돌파(brk)·임박(near) */
function patBuild(u, r, asof) {
  const rows = [], n = { dbl: 0, ihs: 0, wdg: 0, gc: 0 }, rk = { go: 0, brk: 1, near: 2 };
  u.forEach((x, i) => { const v = r[i] && r[i].pt; if (!v || v.d !== asof) return; n[v.p]++; rows.push([x[0], x[1], x[2] || '', v.p, v.s, v.lv, v.bp, v.vr, v.chg, v.pts, '', '', v.sc]); });
  rows.sort((a, b) => rk[a[4]] - rk[b[4]] || b[12] - a[12] || b[7] - a[7]);   /* 단계 → 예시 모양 유사도 점수 순 */
  return { asof, at: new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 19) + '+09:00', n, rows: rows.slice(0, 80) };
}
function loadPL() { try { const o = JSON.parse(fs.readFileSync('pat_ledger.json', 'utf8')); if (Array.isArray(o.days)) return o; } catch (e) {} return { v: 1, days: [] }; }
/* 검증 장부: 포착·돌파 종목의 선정일 KRX 종가 → 다음날 시가·다음날 종가·5거래일 뒤 종가 */
async function patSettle(L, today) {
  for (const day of L.days) {
    if (day.full || day.d >= today) continue;
    const from = day.d.replace(/-/g, ''), res = day.res || {}; let all = true;
    for (const p of day.picks) {
      const c = p[0], old = res[c];
      if (old && old[2] != null) continue;
      try {
        const a = await sise(c, from), i = a.findIndex(x => x.d === from);
        if (i < 0 || !a[i + 1]) { all = false; continue; }
        const kc = await krxClose(c, from), base = isFinite(kc) ? kc : a[i].c, P = v => isFinite(v) && v > 0 ? +((v / base - 1) * 100).toFixed(2) : null;
        const t8 = today.replace(/-/g, ''), d1 = a[i + 1].d;
        let o1 = old ? old[0] : null; if (o1 == null) { const ko = await krxOpen(c, d1); o1 = P(isFinite(ko) ? ko : a[i + 1].o); }
        let c1 = old ? old[1] : null; if (c1 == null && d1 < t8) { const k = await krxClose(c, d1); c1 = P(isFinite(k) ? k : a[i + 1].c); }
        let c5 = null; if (a[i + 5] && a[i + 5].d < t8) { const k = await krxClose(c, a[i + 5].d); c5 = P(isFinite(k) ? k : a[i + 5].c); }
        res[c] = [o1, c1, c5, base];
        if (c5 == null) all = false;
      } catch (e) { all = false; }
    }
    day.res = res;
    const age = (Date.parse(today) - Date.parse(day.d)) / 864e5;
    if (all || age > 16) day.full = 1;
  }
}
function patSummary(L) {
  const S = {};
  L.days.forEach(d => { if (!d.res) return; d.picks.forEach(p => { const x = d.res[p[0]]; if (!x) return; const k = p[1] + '_' + p[2];
    const g = S[k] = S[k] || { n: 0, o: [], c1: [], c5: [] }; g.n++; if (x[0] != null) g.o.push(x[0]); if (x[1] != null) g.c1.push(x[1]); if (x[2] != null) g.c5.push(x[2]); }); });
  const A = a => a.length ? +(a.reduce((s, v) => s + v, 0) / a.length).toFixed(2) : null, W = a => a.length ? Math.round(a.filter(v => v > 0).length / a.length * 100) : null;
  const out = {}; Object.keys(S).forEach(k => { const g = S[k]; out[k] = { n: g.n, o: A(g.o), ow: W(g.o), c1: A(g.c1), c1w: W(g.c1), c5: A(g.c5), c5w: W(g.c5), n5: g.c5.length }; });
  return { days: L.days.length, by: out };
}
async function patLedger(P, asof) {
  const L = loadPL();
  if (dayLocked(L, asof)) console.log('패턴 장부', asof, '이미 기록됨 → 유지');
  else { L.days = L.days.filter(x => x.d !== asof); L.days.push({ d: asof, picks: P.rows.map(x => [x[0], x[3], x[4]]) }); }
  await patSettle(L, new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10));
  L.days.sort((p, q) => p.d < q.d ? -1 : 1); L.days = L.days.slice(-120);
  fs.writeFileSync('pat_ledger.json', JSON.stringify(L));
  return patSummary(L);
}

(async () => {
  const t0 = Date.now();
  let cur = {};
  try { cur = JSON.parse(fs.readFileSync('stats.json', 'utf8')); } catch (e) {}
  /* FT 정산만: 평일 09:06 이후 — 장 마감(15:10)까지 기다리지 않고 어제 선정분 결과(시가·09:05)를 바로 반영 */
  /* 주도주 TOP10만 다시 계산(다른 통계·장부는 건드리지 않음) */
  if (MODE === 'lead') {
    let u = JSON.parse(fs.readFileSync('stocks.json', 'utf8')).kr.filter(x => (x[2] === 'P' || x[2] === 'D') && x[4] >= 5 && !/스팩|SPAC/i.test(x[1]));
    const usx = { sox: await usIdx('.SOX'), nq: await usIdx('.IXIC') };
    const r = await pool(u, x => one(false, x[0], usx)), dts = {};
    r.forEach(v => { if (v) dts[v.last] = (dts[v.last] || 0) + 1; });
    const L10 = lead10(u, r, await idxPct());
    try { leadBase(u, r); } catch (e) { console.log('주도주 기준값 오류', e.message); }
    if (L10) { cur.lead = { asof: Object.keys(dts).sort().pop() || '', at: new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 19) + '+09:00', rows: L10 }; fs.writeFileSync('stats.json', JSON.stringify(cur)); }
    console.log('주도주 TOP10', L10 ? L10.map(x => x[1]).join(', ') : '조건 충족 10종목 미만');
    return;
  }
  /* 패턴만 다시 계산(수동 확인용 · 장부는 건드리지 않음) */
  if (MODE === 'pat') {
    let u = JSON.parse(fs.readFileSync('stocks.json', 'utf8')).kr.filter(x => (x[2] === 'P' || x[2] === 'D') && x[4] >= 5 && !/스팩|SPAC/i.test(x[1]));
    if (LIMIT) u = u.slice(0, LIMIT);
    const r = await pool(u, async x => { const B = 'https://m.stock.naver.com/api/stock/' + x[0] + '/price?pageSize=60&page=';
      const pg = (await Promise.all([1, 2, 3].map(p => soft(B + p)))).filter(Array.isArray); return pg.length >= 2 ? { pt: Pat.detect(pg) } : null; });
    const dts = {}; r.forEach(v => { if (v && v.pt) dts[v.pt.d] = (dts[v.pt.d] || 0) + 1; });
    const asof = Object.keys(dts).sort().pop() || '';
    const P = patBuild(u, r, asof); if (cur.pat && cur.pat.hit) P.hit = cur.pat.hit;
    cur.pat = P; fs.writeFileSync('stats.json', JSON.stringify(cur));
    console.log('패턴', asof, JSON.stringify(P.n), P.rows.map(x => x[1] + ':' + x[3] + '/' + x[4]).join(', '));
    return;
  }
  if (MODE === 'settle') {
    const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
    let L = { v: 1, days: [] }; try { L = JSON.parse(fs.readFileSync('ledger.json', 'utf8')); } catch (e) {}
    const b1 = L.days.filter(x => x.res).length;
    await settleOV(L, today); fs.writeFileSync('ledger.json', JSON.stringify(L));
    const G = loadGL(), b2 = G.days.filter(x => x.res).length;
    try { await settleGL(G, today); } catch (e) { console.log('갭 장부 정산 실패', e.message); }
    fs.writeFileSync('gap_ledger.json', JSON.stringify(G));
    cur.meta = cur.meta || {}; cur.meta.ft = ftMeta();
    if (cur.gap) { try { cur.gap.hit = glSummary(G); } catch (e) {} }
    try { const RB = tuneB(G); if (cur.gap) cur.gap.bnext = { desc: RB.B.desc, at: RB.B.at, why: RB.why, bt: RB.btB, btA: RB.btA, evo: RB.evo }; } catch (e) { console.log('B 조정 실패', e.message); }
    try { const PL = loadPL(); await patSettle(PL, today); fs.writeFileSync('pat_ledger.json', JSON.stringify(PL)); if (cur.pat) cur.pat.hit = patSummary(PL); } catch (e) { console.log('패턴 정산 실패', e.message); }
    fs.writeFileSync('stats.json', JSON.stringify(cur));
    console.log('FT 정산', 'Overnight', b1, '→', L.days.filter(x => x.res).length, '· Gap', b2, '→', G.days.filter(x => x.res).length, JSON.stringify(cur.meta.ft));
    return;
  }
  /* 12/11: 15:10 정각 게시를 위해 15:09:30부터 미리 계산 → 게시 시각 표시는 15:10:00(게시 단계가 15:10:00까지 기다렸다가 올림) */
  const _n = new Date(Date.now() + 9 * 3600e3).toISOString(), _hm = _n.slice(11, 16), _st = (_hm >= '15:09' && _hm < '15:10') ? _n.slice(0, 10) + 'T15:10:00+09:00' : _n.slice(0, 19) + '+09:00';
  const out = { updated: _st, kr: cur.kr || [], us: cur.us || [], meta: cur.meta || {}, gap: cur.gap || null, lead: cur.lead || null, pat: cur.pat || null };
  const dates = {};
  if (MODE === 'kr' || MODE === 'all') {
    let u = JSON.parse(fs.readFileSync('stocks.json', 'utf8')).kr.filter(x => (x[2] === 'P' || x[2] === 'D') && x[4] >= 5 && !/스팩|SPAC/i.test(x[1]));
    if (LIMIT) u = u.slice(0, LIMIT);
    console.log('KR 대상', u.length);
    const usx = { sox: await usIdx('.SOX'), nq: await usIdx('.IXIC') };
    console.log('미국 지수', usx.sox.length, usx.nq.length);
    const r = await pool(u, x => one(false, x[0], usx));
    out.kr = []; let ok = 0; const ldk = leaders(r);
    u.forEach((x, i) => { const v = r[i]; if (!v) return; ok++; dates[v.last] = (dates[v.last] || 0) + 1;
      out.kr.push([x[0], x[1], x[3]].concat(flat(v.meta[0]), flat(v.meta[1]), flat(v.meta[2]), [ldk[i] || 0])); });
    out.meta.kr = { universe: u.length, ok, at: out.updated, asof: Object.keys(dates).sort().pop() || '' };
    try { leadBase(u, r); } catch (e) { console.log('주도주 기준값 오류', e.message); }
    try { const L10 = lead10(u, r, await idxPct()); if (L10) out.lead = { asof: out.meta.kr.asof, at: out.updated, rows: L10 }; } catch (e) { console.log('주도주 TOP10 오류', e.message); }
    try { if (out.meta.kr.asof && ok > 100) { const P = patBuild(u, r, out.meta.kr.asof); P.hit = await patLedger(P, out.meta.kr.asof); out.pat = P; console.log('패턴', JSON.stringify(P.n)); } } catch (e) { console.log('패턴 오류', e.message); }
    console.log('KR 완료', ok, '/', u.length);
    try { if (out.meta.kr.asof && ok > 100) await ledger(out.kr, out.meta.kr.asof); } catch (e) { console.log('장부 오류', e.message); }
    try { if (out.meta.kr.asof && ok > 100) out.gap = await gapRise(u, r, out.meta.kr.asof, out.kr); } catch (e) { console.log('Gap Rise-Pre 오류', e.message); }
    /* Forward Test(FT) 진행 현황: 기본 표본량 20거래일 대비 정산된 일수 */
    try { out.meta.ft = ftMeta(); } catch (e) {}
  }
  if (MODE === 'us' || MODE === 'all') {
    let u = JSON.parse(fs.readFileSync('stocks_us.json', 'utf8')).us.filter(x => (x[4] === 'N' || x[4] === 'Y') && x[6] >= 5000);
    u.sort((a, b) => b[6] - a[6]); u = u.slice(0, LIMIT || 500);
    console.log('US 대상', u.length);
    const r = await pool(u, x => one(true, x[0]));
    out.us = []; let ok = 0; const d2 = {}; const ldu = leaders(r);
    u.forEach((x, i) => { const v = r[i]; if (!v) return; ok++; d2[v.last] = (d2[v.last] || 0) + 1;
      out.us.push([x[0], x[2], x[1], x[5]].concat(flat(v.meta[0]), flat(v.meta[1]), flat(v.meta[2]), [ldu[i] || 0])); });
    out.meta.us = { universe: u.length, ok, at: out.updated, asof: Object.keys(d2).sort().pop() || '' };
    console.log('US 완료', ok, '/', u.length, '· 오늘 봉 보완', SYN, '종목');
  }
  fs.writeFileSync('stats.json', JSON.stringify(out));
  console.log('저장', Math.round((Date.now() - t0) / 1000) + '초', 'kr', out.kr.length, 'us', out.us.length);
})();
