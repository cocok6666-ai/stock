#!/usr/bin/env node
/* ⓒ 2026 아르비스 개발자 · ARVIS. All rights reserved. 무단 복제·수정·배포·유사 서비스 제작 및 AI 도구를 이용한 복제 금지 (LICENSE 참고) */
/* 🌙 나이트 시그널 (12/09) — 정규장 종가에 사서 NXT 종가(20:00)·다음날 NXT 08:05·정규 09:05에 파는 종목 찾기
 *  scan  : 평일 14:30~15:20, 3분마다. NXT 거래 종목만. 장 막판 수급·고가 마감·거래대금 급증·외국인/기관 동반 매집·막판 상승으로 점수(0~100)
 *          처음 잡힌 시각을 남기고, 15:20까지의 마지막 목록을 그날 장부 선정으로 고정
 *  pre   : 평일 08:05~08:25, 어제 목록에 오른 종목의 NXT 프리마켓 가격(08:05 매도가) 기록
 *  settle: 평일 09:06~10:30, 지난 날 선정의 정규 종가(15:30 봉)·NXT 종가(20:00 전 마지막 봉)·08:05·09:05 가격 정산
 * 사용: node scripts/ns_live.js scan|pre|settle /tmp/ns_live.json /tmp/ns_ledger.json */
const fs = require('fs');
const [MODE = 'scan', LIVE = '/tmp/ns_live.json', LEDG = '/tmp/ns_ledger.json'] = process.argv.slice(2);
const CACHE = '/tmp/ns_cache.json';
const H = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://m.stock.naver.com/' };
const get1 = u => fetch(u, { headers: H, signal: AbortSignal.timeout(12000) }).then(r => r.ok ? r.json() : null).catch(() => null);
const get = async u => (await get1(u)) || (await new Promise(r => setTimeout(r, 600)), get1(u));
const N = s => { if (s == null) return NaN; const m = String(s).replace(/[,\s%+]/g, '').match(/-?\d+(?:\.\d+)?/); return m ? parseFloat(m[0]) : NaN; };
const C01 = v => Math.max(0, Math.min(1, v));
const R2 = v => Math.round(v * 100) / 100;
async function pool(a, fn, n = 16) { const out = new Array(a.length); let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < a.length) { const k = i++; out[k] = await fn(a[k]); } })); return out; }
const load = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return d; } };
const save = (p, o) => { fs.writeFileSync(p + '.tmp', JSON.stringify(o)); fs.renameSync(p + '.tmp', p); };
const K = process.env.NS_AT || new Date(Date.now() + 9 * 3600e3).toISOString(),   /* NS_AT: 점검용 시각 지정(예 2026-12-08T15:15) */
  TODAY = K.slice(0, 10), HM = K.slice(11, 16), D8 = TODAY.replace(/-/g, '');
const minute = (c, d8, a, b) => get('https://api.stock.naver.com/chart/domestic/item/' + c + '/minute?startDateTime=' + d8 + a + '&endDateTime=' + d8 + b)
  .then(j => (Array.isArray(j) ? j : []).map(x => ({ t: String(x.localDateTime || '').slice(8, 12), o: N(x.openPrice), h: N(x.highPrice), l: N(x.lowPrice), c: N(x.currentPrice != null ? x.currentPrice : x.closePrice), v: N(x.accumulatedTradingVolume) || 0 })).filter(x => x.c > 0).sort((p, q) => p.t < q.t ? -1 : 1));

async function base(u) {
  /* 하루 한 번: NXT 거래 여부(basic overMarketPriceInfo), 전일 종가·20일 평균 거래대금(일봉), 최근 5일 외국인·기관 순매수(integration) */
  let C = load(CACHE, {}); if (C.day !== TODAY) C = { day: TODAY, b: {} };
  const need = u.filter(x => !C.b[x[0]]);
  if (need.length) {
    await pool(need, async x => {
      const c = x[0];
      const [bs, dp, it] = await Promise.all([get('https://m.stock.naver.com/api/stock/' + c + '/basic'), get('https://m.stock.naver.com/api/stock/' + c + '/price?pageSize=25&page=1'), get('https://m.stock.naver.com/api/stock/' + c + '/integration')]);
      if (!bs || !Array.isArray(dp)) return;
      const days = dp.map(r => ({ d: String(r.localTradedAt || '').slice(0, 10), c: N(r.closePrice), v: N(r.accumulatedTradingVolume) })).filter(r => r.d && r.d < TODAY && r.c > 0);
      const av = days.slice(0, 20), av20 = av.length ? av.reduce((s, r) => s + r.c * r.v, 0) / av.length : 0;
      const dt = ((it && it.dealTrendInfos) || []).slice(0, 5).map(r => [N(r.foreignerPureBuyQuant) || 0, N(r.organPureBuyQuant) || 0]);
      const both = dt.filter(r => r[0] > 0 && r[1] > 0).length, net = dt.reduce((s, r) => s + r[0] + r[1], 0);
      const mn10 = Math.min.apply(null, days.slice(0, 10).map(r => r.c));
      C.b[c] = { nxt: bs.overMarketPriceInfo ? 1 : 0, pc: days[0] ? days[0].c : 0, pc2: days[1] ? days[1].c : 0, mn10: isFinite(mn10) ? mn10 : 0, av20, both, net: net > 0 ? 1 : 0 };
    });
    save(CACHE, C);
  }
  return C.b;
}

async function scan() {
  const wd = new Date(TODAY + 'T12:00:00Z').getUTCDay();
  if (wd < 1 || wd > 5 || HM < '14:30') return;
  let S = load(LIVE, {}); if (S.d !== TODAY) S = { d: TODAY, first: {}, seen: [] };
  if (HM > '15:20') { if (!S.fin) { S.fin = 1; save(LIVE, S); } return; }            /* 15:20 이후 목록 고정(종가 동시호가) */
  const u = JSON.parse(fs.readFileSync('stocks.json', 'utf8')).kr.filter(x => (x[2] === 'P' || x[2] === 'D') && x[4] >= 5 && !/스팩|SPAC/i.test(x[1]));
  const B = await base(u), uu = u.filter(x => B[x[0]] && B[x[0]].nxt);
  const T = HM.replace(':', ''), mins = Math.min(380, (+HM.slice(0, 2) * 60 + +HM.slice(3)) - 540), frac = Math.max(0.5, mins / 380);
  const PX = {};
  const r = await pool(uu, async x => {
    const c = x[0], b = B[c], m = (await minute(c, D8, '0900', T)).filter(z => z.t < '1520');
    if (m.length < 120 || !(b.pc > 0)) return null;
    const px = m[m.length - 1].c, hi = Math.max(...m.map(z => z.h || z.c)), lo = Math.min(...m.map(z => z.l || z.c)), chg = px / b.pc - 1;
    if (!(chg > 0.005 && chg < 0.25)) return null;                                  /* 오르는 중 · 상한가 근처(매수 불가) 제외 */
    /* 과열 제외(12/09): 이틀 연속 +15%↑ · 이틀 합계 +40%↑ · 오늘 +15%↑ 이면서 10일 저점 대비 +60%↑ → 다음 날 갭하락이 잦음 */
    const g1 = b.pc2 > 0 ? b.pc / b.pc2 - 1 : 0, r10 = b.mn10 > 0 ? px / b.mn10 - 1 : 0;
    if ((chg >= 0.15 && g1 >= 0.15) || chg + g1 >= 0.40 || (chg >= 0.15 && r10 >= 0.60)) return null;
    const val = m.reduce((s, z) => s + z.c * z.v, 0); if (val < 3e9) return null;     /* 거래대금 30억 미만 제외(애프터 유동성) */
    const late = m.filter(z => z.t >= '1430'), mid = m.filter(z => z.t >= '1000' && z.t < '1430');
    const pm = a => a.length ? a.reduce((s, z) => s + z.v, 0) / a.length : 0;
    const li = pm(mid) > 0 ? pm(late) / pm(mid) : 0;                                 /* 막판(14:30~) 분당 거래량 ÷ 장중(10:00~14:30) */
    const pos = hi > lo ? (px - lo) / (hi - lo) : 0.5;                                /* 오늘 고가·저가 사이 위치(1 = 고가 마감) */
    const vs = b.av20 > 0 ? val / (b.av20 * frac) : 0;                                /* 거래대금 ÷ 20일 평균(시간 환산) */
    const p1430 = (m.find(z => z.t >= '1430') || {}).c || px, lr = px / p1430 - 1;      /* 14:30 이후 상승률 */
    if (pos < 0.6 || li < 1) return null;
    const acc = b.both / 5 * 0.7 + (b.net ? 0.3 : 0);
    const sc = Math.round(100 * (0.30 * C01((li - 1) / 1.5) + 0.25 * C01((pos - 0.6) / 0.4) + 0.20 * C01((vs - 1) / 2) + 0.15 * acc + 0.10 * C01(lr / 0.02)));
    if (sc < 50) return null;
    PX[c] = px;
    return [c, x[1], sc, R2(chg * 100), Math.round(pos * 100), R2(li), R2(vs), b.both, R2(lr * 100), Math.round(val / 1e8)];
  });
  const rows = r.filter(Boolean).sort((a, b) => b[2] - a[2]).slice(0, 15);
  rows.forEach(x => { if (!S.first[x[0]]) S.first[x[0]] = HM; x.push(S.first[x[0]], x[2] >= 75 ? 1 : 0, ''); if (S.seen.indexOf(x[0]) < 0) S.seen.push(x[0]); });
  /* 한 번 잡힌 종목은 그날 목록에서 빼지 않는다(12/09): 지금 조건 밖이면 마지막 값으로 남기고 12번째 칸에 이탈 시각 */
  S.keep = S.keep || {}; const now = {};
  rows.forEach(x => { S.keep[x[0]] = x; now[x[0]] = 1; });
  const off = Object.keys(S.keep).filter(c => !now[c]).map(c => { const k = S.keep[c]; if (!k[12]) k[12] = HM; return k; });
  /* 15:20 확정(12/10): 75점에 처음 오른 가격(fp)을 남기고, 그 뒤 한 번이라도 75점 밑으로 내려가거나 조건에서 빠지면 이탈(br).
   * 앱은 15:20 이후 [75점 유지 · 이탈 없음 · 지금 가격 ≥ 처음 포착 가격] 종목만 확정 추천 → 종가 매수 */
  S.fp = S.fp || {}; S.br = S.br || {};
  rows.forEach(x => { const c = x[0]; if (x[2] >= 75 && !S.fp[c]) S.fp[c] = PX[c]; if (S.fp[c] && x[2] < 75 && !S.br[c]) S.br[c] = HM; });
  off.forEach(x => { if (S.fp[x[0]] && !S.br[x[0]]) S.br[x[0]] = HM; });
  const all = rows.concat(off.sort((a, b) => b[2] - a[2]));
  all.forEach(x => { const c = x[0]; x[13] = S.fp[c] || 0; x[14] = S.br[c] || ''; if (PX[c]) x[15] = PX[c]; });
  S.t = HM; S.fin = 0; S.n = uu.length; S.rows = all;
  const ok = x => x[2] >= 75 && x[13] > 0 && !x[14] && x[15] >= x[13];
  /* 15:10 확정(12/10): 15:10 이후 첫 판별에서 통과한 종목을 그날 확정으로 고정(그 뒤 점수가 바뀌어도 유지) → 15:10~15:20 장중 매수 시간 확보 */
  if (HM >= '15:10' && !S.cf) S.cf = rows.filter(ok).map(x => x[0]);
  all.forEach(x => { x[16] = S.cf && S.cf.indexOf(x[0]) >= 0 ? 1 : 0; });
  const conf = S.cf || [];
  save(LIVE, S);
  /* 장부: 15:20까지의 마지막 목록 상위 10종목이 그날 선정(종가 매수 대상) */
  const L = load(LEDG, { v: 1, days: [] });
  L.days = L.days.filter(x => x.d !== TODAY).concat([{ d: TODAY, t: HM, picks: rows.slice(0, 10).map(x => [x[0], x[1], x[2]]), conf, seen: S.seen.slice() }]).sort((p, q) => p.d < q.d ? -1 : 1).slice(-120);
  save(LEDG, L);
  console.log('나이트 시그널', HM, '대상', uu.length, '선정', rows.length, rows.slice(0, 5).map(x => x[1] + ':' + x[2]).join(', '));
}

async function pre() {
  if (HM < '08:05' || HM > '08:25') return;
  const L = load(LEDG, { v: 1, days: [] }), d = L.days.filter(x => x.d < TODAY).pop();
  if (!d || (d.pre && d.preD === TODAY)) return;
  const pre = {};
  await pool(d.seen || [], async c => {
    const b = await get('https://m.stock.naver.com/api/stock/' + c + '/basic'), m = (b && b.overMarketPriceInfo) || {};
    if (String(m.tradingSessionType || '').toUpperCase() !== 'PRE_MARKET' || !String(m.localTradedAt || '').startsWith(TODAY)) return;
    const p = N(m.overPrice); if (p > 0) pre[c] = [p, String(m.localTradedAt).slice(11, 16)];
  }, 8);
  if (!Object.keys(pre).length && HM < '08:15') return;                             /* 아직 체결 전이면 다음 회차에 */
  d.pre = pre; d.preD = TODAY; save(LEDG, L); console.log('나이트 시그널 08:05 기록', d.d, Object.keys(pre).length);
}

async function settle() {
  if (HM < '09:06') return;
  const L = load(LEDG, { v: 1, days: [] }); let ch = 0;
  for (const d of L.days) {
    if (d.full || d.d >= TODAY) continue;
    const d8 = d.d.replace(/-/g, ''), res = d.res || {}, nd = d.preD || TODAY, nd8 = nd.replace(/-/g, '');
    await pool(d.seen || [], async c => {
      const x = res[c] || [null, null, null, null];
      if (x[0] == null) { const a = await minute(c, d8, '1500', '1530'), z = a.filter(q => q.t <= '1530').pop(); if (z) x[0] = z.c; }
      if (x[1] == null) { const a = await minute(c, d8, '1531', '2000'), z = a.filter(q => q.t < '2000').pop(); if (z) x[1] = z.c; }
      if (x[2] == null && d.pre && d.pre[c]) x[2] = d.pre[c][0];
      if (x[3] == null && HM >= '09:06') { const a = await minute(c, nd8, '0900', '0906'), z = a.find(q => q.t === '0905') || a.filter(q => q.t < '0905').pop(); if (z) x[3] = z.t === '0905' && z.o > 0 ? z.o : z.c; }
      res[c] = x;
    }, 8);
    d.res = res; ch++;
    const age = (Date.parse(TODAY) - Date.parse(d.d)) / 864e5;
    if ((d.seen || []).every(c => res[c] && res[c][0] != null && res[c][3] != null) || age > 6) d.full = 1;
  }
  if (ch) { save(LEDG, L); console.log('나이트 시그널 정산', ch, '일'); }
}

(MODE === 'pre' ? pre : MODE === 'settle' ? settle : scan)().catch(e => console.log('나이트 시그널 오류', e.message));
