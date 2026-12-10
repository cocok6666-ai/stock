#!/usr/bin/env node
/* ⓒ 2026 아르비스 개발자 · ARVIS. 하루 점검(분석용, 게시 안 함)
 *  ① 턴 시그널: pat_live(그날 마지막 판)로 14:30 확정 규칙을 분봉에 다시 적용 → 확정/탈락 종목의 14:30 이후·포착 이후 흐름
 *  ② CODES 종목의 그날 분봉 요약(시가·고가·저가·종가, 10분 간격) */
const fs = require('fs');
const H = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://m.stock.naver.com/' };
const get1 = u => fetch(u, { headers: H, signal: AbortSignal.timeout(12000) }).then(r => r.ok ? r.json() : null).catch(() => null);
const get = async u => (await get1(u)) || (await new Promise(r => setTimeout(r, 600)), get1(u));
const N = s => { if (s == null) return NaN; const m = String(s).replace(/[,\s%+]/g, '').match(/-?\d+(?:\.\d+)?/); return m ? parseFloat(m[0]) : NaN; };
const minute = (c, d8, a, b) => get('https://api.stock.naver.com/chart/domestic/' + (/^KOS/.test(c) ? 'index/' : 'item/') + c + '/minute?startDateTime=' + d8 + a + '&endDateTime=' + d8 + b)
  .then(j => (Array.isArray(j) ? j : []).map(x => ({ t: String(x.localDateTime || '').slice(8, 12), o: N(x.openPrice), h: N(x.highPrice), l: N(x.lowPrice), c: N(x.currentPrice != null ? x.currentPrice : x.closePrice), v: N(x.accumulatedTradingVolume) || 0 })).filter(x => x.c > 0).sort((p, q) => p.t < q.t ? -1 : 1));
async function pool(a, fn, n = 10) { const out = new Array(a.length); let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < a.length) { const k = i++; out[k] = await fn(a[k]); } })); return out; }
const P = (a, b) => b > 0 && a > 0 ? +((a / b - 1) * 100).toFixed(2) : null;
(async () => {
  const D = process.env.DAY, D8 = D.replace(/-/g, '');
  for (const c of (process.env.CODES || '').split(',').filter(Boolean)) {
    for (const d of (process.env.CDAYS || D).split(',')) {
      const m = await minute(c, d.replace(/-/g, ''), '0800', '2000');
      const reg = m.filter(z => z.t >= '0900' && z.t <= '1530');
      if (!m.length) { console.log('MIN', c, d, '없음'); continue; }
      const pre = m.filter(z => z.t < '0900'), aft = m.filter(z => z.t > '1530');
      const pts = reg.filter(z => /^(09[0-5]|1[0-5][0-5])0$/.test(z.t) || z.t <= '0915').map(z => z.t + ':' + z.c);
      console.log('MIN', c, d, 'pre', pre.length ? pre[0].t + ' ' + pre[0].c + '→' + pre[pre.length - 1].c : '-', 'O', reg[0] && reg[0].o, 'H', Math.max(...reg.map(z => z.h)), 'L', Math.min(...reg.map(z => z.l)), 'C', reg.length && reg[reg.length - 1].c, 'aft', aft.length ? aft[aft.length - 1].c : '-');
      console.log('   ', pts.join(' '));
    }
  }
  if (!fs.existsSync('/tmp/pl.json')) return;
  const L = JSON.parse(fs.readFileSync('/tmp/pl.json', 'utf8')); if (L.d !== D) { console.log('pat_live 날짜 다름', L.d); return; }
  const go = L.rows.filter(x => x[4] === 'go' && (+x[12] || 0) >= 75);
  const res = await pool(go, async x => {
    const m = await minute(x[0], D8, '0900', '1530'); if (!m.length) return null;
    const t0 = String(x[10] || '0905').replace(':', ''), cp = x[13] > 0 ? x[13] : (m.find(z => z.t >= t0) || {}).c, bo = +x[5];
    const atC = (m.find(z => z.t >= t0) || {}).c, at1430 = (m.find(z => z.t >= '1430') || {}).c, close = m[m.length - 1].c;
    const lowSince = Math.min(...m.filter(z => z.t >= t0 && z.t < '1430').map(z => z.l || z.c));
    const lowAfter = Math.min(...m.filter(z => z.t >= '1430').map(z => z.l || z.c));
    const mins = (+t0.slice(0, 2) * 60 + +t0.slice(2));
    const conf = x[12] >= 80 && mins <= 12 * 60 + 30 && (!x[14] || x[14] > '14:30') && at1430 >= cp * 0.995 && at1430 >= bo && lowSince >= cp * 0.98;
    return { n: x[1], c: x[0], sc: x[12], pat: x[3], t: x[10], off: x[14], cp, conf,
      dd: P(lowSince, cp), p1430: P(at1430, cp), c_cp: P(close, cp), c_1430: P(close, at1430), low_after1430: P(lowAfter, at1430) };
  });
  for (const r of res.filter(Boolean).sort((a, b) => b.conf - a.conf || b.sc - a.sc)) console.log('PT ' + JSON.stringify(r));
})();
