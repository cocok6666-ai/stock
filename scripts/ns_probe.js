#!/usr/bin/env node
/* ⓒ 2026 아르비스 개발자 · ARVIS. 나이트 시그널 점검(분석용, 게시 안 함): 지난 며칠 14:30~15:19를 3분 단위로 다시 판별해
 * 75점 이상에 처음 오른 순간 가격 → 이후 10·30분 최저, 15:30 종가, 다음날 09:00 시가를 비교 */
const fs = require('fs');
const H = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://m.stock.naver.com/' };
const get1 = u => fetch(u, { headers: H, signal: AbortSignal.timeout(12000) }).then(r => r.ok ? r.json() : null).catch(() => null);
const get = async u => (await get1(u)) || (await new Promise(r => setTimeout(r, 600)), get1(u));
const N = s => { if (s == null) return NaN; const m = String(s).replace(/[,\s%+]/g, '').match(/-?\d+(?:\.\d+)?/); return m ? parseFloat(m[0]) : NaN; };
const C01 = v => Math.max(0, Math.min(1, v));
async function pool(a, fn, n = 12) { const out = new Array(a.length); let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < a.length) { const k = i++; out[k] = await fn(a[k]); } })); return out; }
const minute = (c, d8, a, b) => get('https://api.stock.naver.com/chart/domestic/item/' + c + '/minute?startDateTime=' + d8 + a + '&endDateTime=' + d8 + b)
  .then(j => (Array.isArray(j) ? j : []).map(x => ({ t: String(x.localDateTime || '').slice(8, 12), o: N(x.openPrice), h: N(x.highPrice), l: N(x.lowPrice), c: N(x.currentPrice != null ? x.currentPrice : x.closePrice), v: N(x.accumulatedTradingVolume) || 0 })).filter(x => x.c > 0).sort((p, q) => p.t < q.t ? -1 : 1));
const DAYS = (process.env.DAYS || '').split(',').filter(Boolean);
const TIMES = []; for (let m = 14 * 60 + 30; m <= 15 * 60 + 19; m += 3) TIMES.push(String(Math.floor(m / 60)).padStart(2, '0') + String(m % 60).padStart(2, '0'));
(async () => {
  const u = JSON.parse(fs.readFileSync('stocks.json', 'utf8')).kr.filter(x => (x[2] === 'P' || x[2] === 'D') && x[4] >= 5 && !/스팩|SPAC/i.test(x[1]));
  const B = {};
  await pool(u, async x => {
    const c = x[0];
    const [bs, dp, it] = await Promise.all([get('https://m.stock.naver.com/api/stock/' + c + '/basic'), get('https://m.stock.naver.com/api/stock/' + c + '/price?pageSize=40&page=1'), get('https://m.stock.naver.com/api/stock/' + c + '/integration')]);
    if (!bs || !bs.overMarketPriceInfo || !Array.isArray(dp)) return;
    const days = dp.map(r => ({ d: String(r.localTradedAt || '').slice(0, 10), c: N(r.closePrice), o: N(r.openPrice), v: N(r.accumulatedTradingVolume) })).filter(r => r.d && r.c > 0);
    const dt = ((it && it.dealTrendInfos) || []).map(r => ({ d: String(r.bizdate || '').replace(/(\d{4})(\d\d)(\d\d)/, '$1-$2-$3'), f: N(r.foreignerPureBuyQuant) || 0, o: N(r.organPureBuyQuant) || 0 }));
    B[c] = { name: x[1], days, dt };
  });
  console.log('NXT 대상', Object.keys(B).length);
  const ev = [];
  for (const D of DAYS) {
    const D8 = D.replace(/-/g, ''), first = {};
    const res = await pool(Object.keys(B), async c => {
      const b = B[c], prev = b.days.filter(r => r.d < D), nxt = b.days.filter(r => r.d > D).slice(-1)[0];
      if (prev.length < 21) return null;
      const pc = prev[0].c, pc2 = prev[1].c, av = prev.slice(0, 20), av20 = av.reduce((s, r) => s + r.c * r.v, 0) / av.length;
      const mn10 = Math.min(...prev.slice(0, 10).map(r => r.c));
      const dt = b.dt.filter(r => r.d < D).slice(0, 5), both = dt.filter(r => r.f > 0 && r.o > 0).length, net = dt.reduce((s, r) => s + r.f + r.o, 0) > 0 ? 1 : 0;
      const M = await minute(c, D8, '0900', '1535'); if (M.length < 200) return null;
      const nextO = nxt ? nxt.o : null, close = (M.filter(z => z.t <= '1530').slice(-1)[0] || {}).c;
      return { c, b, pc, pc2, av20, mn10, both, net, M, nextO, close };
    });
    for (const T of TIMES) {
      const mins = (+T.slice(0, 2) * 60 + +T.slice(2)) - 540, frac = Math.max(0.5, Math.min(380, mins) / 380);
      for (const R of res) {
        if (!R) continue;
        const m = R.M.filter(z => z.t <= T && z.t < '1520'); if (m.length < 120) continue;
        const px = m[m.length - 1].c, hi = Math.max(...m.map(z => z.h || z.c)), lo = Math.min(...m.map(z => z.l || z.c)), chg = px / R.pc - 1;
        if (!(chg > 0.005 && chg < 0.25)) continue;
        const g1 = R.pc2 > 0 ? R.pc / R.pc2 - 1 : 0, r10 = R.mn10 > 0 ? px / R.mn10 - 1 : 0;
        if ((chg >= 0.15 && g1 >= 0.15) || chg + g1 >= 0.40 || (chg >= 0.15 && r10 >= 0.60)) continue;
        const val = m.reduce((s, z) => s + z.c * z.v, 0); if (val < 3e9) continue;
        const late = m.filter(z => z.t >= '1430'), mid = m.filter(z => z.t >= '1000' && z.t < '1430');
        const pm = a => a.length ? a.reduce((s, z) => s + z.v, 0) / a.length : 0;
        const li = pm(mid) > 0 ? pm(late) / pm(mid) : 0, pos = hi > lo ? (px - lo) / (hi - lo) : 0.5, vs = R.av20 > 0 ? val / (R.av20 * frac) : 0;
        const p1430 = (m.find(z => z.t >= '1430') || {}).c || px, lr = px / p1430 - 1;
        if (pos < 0.6 || li < 1) continue;
        const acc = R.both / 5 * 0.7 + (R.net ? 0.3 : 0);
        const parts = [0.30 * C01((li - 1) / 1.5), 0.25 * C01((pos - 0.6) / 0.4), 0.20 * C01((vs - 1) / 2), 0.15 * acc, 0.10 * C01(lr / 0.02)];
        const sc = Math.round(100 * parts.reduce((a, b) => a + b, 0));
        if (sc < 75 || first[R.c]) continue;
        first[R.c] = 1;
        const after = R.M.filter(z => z.t > T), lowIn = k => { const a = after.slice(0, k); return a.length ? Math.min(...a.map(z => z.l || z.c)) : px; };
        const p = v => v ? +((v / px - 1) * 100).toFixed(2) : null;
        /* 직전 흐름: 마지막 1·3분 봉 크기, 고가 대비 위치, 오늘 등락 */
        const k3 = m.slice(-4), jump3 = k3.length > 3 ? px / k3[0].c - 1 : 0, last1 = m.length > 1 ? px / m[m.length - 2].c - 1 : 0;
        const v3 = m.slice(-3).reduce((s, z) => s + z.v, 0), vlate = late.length ? late.reduce((s, z) => s + z.v, 0) : 0;
        ev.push({ d: D, t: T, c: R.c, n: R.b.name, sc, chg: +(chg * 100).toFixed(2), pos: Math.round(pos * 100), li: +li.toFixed(2), vs: +vs.toFixed(2), both: R.both, lr: +(lr * 100).toFixed(2),
          j3: +(jump3 * 100).toFixed(2), l1: +(last1 * 100).toFixed(2), v3s: vlate ? +(v3 / vlate).toFixed(2) : 0, hi: +((px / hi - 1) * 100).toFixed(2),
          m10: p(lowIn(10)), m30: p(lowIn(30)), cl: p(R.close), nx: p(R.nextO), parts: parts.map(x => Math.round(x * 100)) });
      }
    }
  }
  for (const e of ev) console.log('EV ' + JSON.stringify(e));
})();
