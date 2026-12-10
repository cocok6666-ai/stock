// ⓒ 2026 아르비스 개발자 · ARVIS. All rights reserved.
// 시세 수집(scripts/fetch_quotes.py 이식): 네이버 증권(국내·해외·환율·원자재·채권) + 비트코인
import { UA, getJ, num, fmt, sgn, kst, KST_MS } from './util.js';

const KR_EXT = new Set(['069500', '395160', '005930', '000660']);
const EXT_KEYS = new Set([...KR_EXT, 'NVDA', 'SKHY', 'MU', 'SNDK', 'AVGO', 'AMD', 'SOXL']);
const M = 'https://m.stock.naver.com/api';
const A = 'https://api.stock.naver.com';

function tlabel(t, live) {
  const age = (Date.now() - t) / 1000;
  if (live == null) live = age < 1800;
  const k = kst(t);
  if (live && age < 3600) return k.hm + ' 현재';
  return k.md + ' ' + k.hm + ' 종가';
}
const ftypeOf = (d) => String(((d.compareToPreviousPrice || d.fluctuationsType || {}).name) || '').toUpperCase();
const isDn = (f) => f === 'FALLING' || f === 'LOWER_LIMIT';
const isUp = (f) => f === 'RISING' || f === 'UPPER_LIMIT';

function extInfo(d, kr, reg) {
  const o = d.overMarketPriceInfo || {};
  const sess = String(o.tradingSessionType || '').toUpperCase();
  const price = num(o.overPrice);
  if (!['PRE_MARKET', 'AFTER_MARKET'].includes(sess) || price == null || !o.localTradedAt) return null;
  const t = Date.parse(o.localTradedAt);
  if (!isFinite(t)) return null;
  const age = (Date.now() - t) / 1000;
  if (age > 10 * 3600) return null;
  const f = String(((o.compareToPreviousPrice || {}).name) || '').toUpperCase();
  let chg = num(o.compareToPreviousClosePrice), ratio = num(o.fluctuationsRatio);
  if (chg == null || ratio == null) return null;
  chg = isDn(f) ? -Math.abs(chg) : isUp(f) ? Math.abs(chg) : chg;
  ratio = isDn(f) ? -Math.abs(ratio) : isUp(f) ? Math.abs(ratio) : ratio;
  const nd = kr ? 0 : 2;
  if (kr && reg) { chg = price - reg; ratio = chg / reg * 100; }
  const live = String(o.overMarketStatus || '').toUpperCase() === 'OPEN';
  const label = (kr ? 'NXT ' : '') + (sess === 'PRE_MARKET' ? '프리마켓' : '애프터마켓');
  return { l: label, v: fmt(price, nd), p: sgn(ratio), d: sgn(chg, nd), t: kst(t).hm + (live && age < 900 ? ' 현재' : !live ? ' 마감' : ' 지연') };
}

export async function collectQuotes(prev) {
  const items = {}, errors = [], RAWJ = {};
  const attempt = async (label, ...fns) => {
    for (const fn of fns) {
      try { await fn(); return true; } catch (e) { errors.push((label + ': ' + (e && e.message || e)).slice(0, 200)); }
    }
    return false;
  };
  const naver = async (url, key, nd = 2, vol = false) => {
    const j = await getJ(url);
    RAWJ[key] = j;
    const d = j.exchangeInfo || j;
    const price = num(d.closePrice);
    const f = ftypeOf(d);
    let chg = num(d.compareToPreviousClosePrice);
    if (chg == null) chg = num(d.fluctuations);
    let ratio = num(d.fluctuationsRatio);
    if (price == null || chg == null) throw new Error('price/change missing');
    chg = isDn(f) ? -Math.abs(chg) : isUp(f) ? Math.abs(chg) : chg;
    ratio = ratio == null ? (price !== chg ? chg / (price - chg) * 100 : 0) : isDn(f) ? -Math.abs(ratio) : isUp(f) ? Math.abs(ratio) : ratio;
    const t = d.localTradedAt ? Date.parse(d.localTradedAt) : Date.now();
    const st = String(d.marketStatus || '').toUpperCase();
    const live = st === 'OPEN' ? true : st === 'CLOSE' ? false : null;
    const it = { v: fmt(price, nd), p: sgn(ratio), d: sgn(chg, nd), t: tlabel(t, live) };
    if (vol) { const v = num(d.accumulatedTradingVolume); if (v) it.x = fmt(v, 0); }
    if (EXT_KEYS.has(key)) { const e = extInfo(j, KR_EXT.has(key), KR_EXT.has(key) ? price : null); if (e) it.e = e; }
    items[key] = it;
  };
  const pollingStock = async (code) => {
    const j = await getJ('https://polling.finance.naver.com/api/realtime/domestic/stock/' + code);
    const d = (j.datas || [])[0];
    if (!d) throw new Error('no data');
    const price = num(d.closePrice), f = ftypeOf(d);
    const chg = isDn(f) ? -Math.abs(num(d.compareToPreviousClosePrice)) : Math.abs(num(d.compareToPreviousClosePrice));
    const ratio = isDn(f) ? -Math.abs(num(d.fluctuationsRatio)) : Math.abs(num(d.fluctuationsRatio));
    const st = String(d.marketStatus || '').toUpperCase();
    const it = { v: fmt(price, 0), p: sgn(ratio), d: sgn(chg, 0), t: tlabel(Date.parse(d.localTradedAt), st === 'OPEN' ? true : st === 'CLOSE' ? false : null) };
    const v = num(d.accumulatedTradingVolume); if (v) it.x = fmt(v, 0);
    const e = extInfo(d, true, price); if (e) it.e = e;
    RAWJ[code] = j; items[code] = it;
  };

  // 서로 독립인 조회는 한꺼번에(병렬)
  await Promise.all([
    attempt('KOSPI', () => naver(M + '/index/KOSPI/basic', 'KOSPI')),
    attempt('KOSDAQ', () => naver(M + '/index/KOSDAQ/basic', 'KOSDAQ')),
    attempt('K200F', () => naver(M + '/index/FUT/basic', 'K200F')),
    ...['069500', '395160', '005930', '000660'].map((c) => attempt(c, () => naver(M + '/stock/' + c + '/basic', c, 0, true), () => pollingStock(c))),
    attempt('DJI', () => naver(A + '/index/.DJI/basic', 'DJI')),
    attempt('IXIC', () => naver(A + '/index/.IXIC/basic', 'IXIC')),
    attempt('SPX', () => naver(A + '/index/.INX/basic', 'SPX'), () => naver(A + '/index/.SPX/basic', 'SPX')),
    attempt('SOX', () => naver(A + '/index/.SOX/basic', 'SOX')),
    attempt('VIX', () => naver(A + '/index/.VIX/basic', 'VIX')),
    attempt('NDX', () => naver(A + '/index/.NDX/basic', 'NDX')),
    attempt('USDKRW', () => naver(A + '/marketindex/exchange/FX_USDKRW', 'USDKRW')),
    attempt('WTI', () => naver(A + '/marketindex/energy/CLcv1', 'WTI')),
    attempt('BRENT', () => naver(A + '/marketindex/energy/LCOcv1', 'BRENT')),
    attempt('DUBAI', () => naver(A + '/marketindex/energy/DCBc1', 'DUBAI')),
    attempt('GOLD', () => naver(A + '/marketindex/metals/GCcv1', 'GOLD')),
    attempt('US10Y', () => naver(A + '/marketindex/bond/US10YT=RR', 'US10Y', 3)),
    attempt('US2Y', () => naver(A + '/marketindex/bond/US2YT=RR', 'US2Y', 3)),
    attempt('NQF', () => naver(A + '/futures/NQcv1/basic', 'NQF')),
    ...[['NVDA', ['NVDA.O']], ['SKHY', ['SKHY.O', 'SKHY.K', 'SKHY']], ['MU', ['MU.O']], ['SNDK', ['SNDK.O']], ['AVGO', ['AVGO.O']], ['AMD', ['AMD.O']], ['SOXL', ['SOXL.K']]]
      .map(([k, cs]) => attempt(k, ...cs.map((c) => () => naver(A + '/stock/' + c + '/basic', k)))),
    investAndBreadth(items, errors),
    attempt('BTC', () => btcYahoo(items), () => btcGecko(items)),
  ]);
  await attempt('SPRD', async () => {
    const a = items.US10Y, b = items.US2Y;
    const sp = num(a.v) - num(b.v), ch = num(a.d) - num(b.d);
    items.SPRD = { v: sp < 0 ? sgn(sp, 2) : fmt(sp, 2), p: sgn(ch, 3), d: sgn(ch, 3), t: a.t || '' };
  });

  // 국내 4종목 정규장 행 보정(KRX 15:30 종가 기준)
  const KRC = JSON.parse(JSON.stringify(((prev && prev.hist) || {}).krc || {}));
  for (const c of ['069500', '395160', '005930', '000660']) {
    try { await fixRegular(c, items, RAWJ, KRC); } catch (e) { errors.push(('fix_regular ' + c + ': ' + (e && e.message || e)).slice(0, 200)); }
  }
  const now = Date.now();
  return { updated: kst(now).iso, items, errors, hist: buildHist(now, items, prev, KRC), src: 'cf' };
}

async function investAndBreadth(items, errors) {
  await Promise.all([['KOSPI', 'KFRGN', 'KINST', 'KPER', 'KBRD'], ['FUT', 'FFRGN', 'FINST', 'FPER', null], ['KOSDAQ', null, null, null, 'QBRD']].map(async ([code, fk, ik, pk, bk]) => {
    let j;
    try { j = await getJ(M + '/index/' + code + '/integration'); } catch (e) { errors.push((code + ' integration: ' + e.message).slice(0, 200)); return; }
    const deal = j.dealTrendInfo || {}, bd = String(deal.bizdate || '');
    const tl = bd.length === 8 ? bd.slice(4, 6) + '/' + bd.slice(6, 8) + ' 기준' : '';
    for (const [key, fld] of [[fk, 'foreignValue'], [ik, 'institutionalValue'], [pk, 'personalValue']]) {
      const v = num(deal[fld]);
      if (key && v != null) items[key] = { v: sgn(v, 0), p: sgn(v, 0), d: v > 0 ? '순매수' : v < 0 ? '순매도' : '보합', t: tl };
    }
    const ud = j.upDownStockInfo || {};
    if (bk && Object.keys(ud).length) {
      const rise = (num(ud.upperCount) || 0) + (num(ud.riseCount) || 0), fall = (num(ud.lowerCount) || 0) + (num(ud.fallCount) || 0), st = num(ud.steadyCount) || 0;
      if (rise + fall > 0) items[bk] = { v: fmt(rise, 0) + ' / ' + fmt(fall, 0), p: sgn(rise - fall, 0), d: '보합 ' + fmt(st, 0), t: '상승 / 하락' };
    }
  }));
}

function putIt(items, key, price, prev, t, live, nd) {
  const d = price - prev, p = d / prev * 100;
  items[key] = { v: fmt(price, nd), p: sgn(p), d: sgn(d, nd), t: tlabel(t, live) };
}
async function btcYahoo(items) {
  const j = await getJ('https://query1.finance.yahoo.com/v8/finance/chart/BTC-USD?range=1d&interval=5m');
  const m = j.chart.result[0].meta, px = m.regularMarketPrice, pct = m.regularMarketChangePercent;
  if (pct == null) throw new Error('no pct');
  putIt(items, 'BTC', px, px / (1 + pct / 100), m.regularMarketTime * 1000, true, 0);
}
async function btcGecko(items) {
  const j = (await getJ('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd&include_24hr_change=true')).bitcoin;
  putIt(items, 'BTC', j.usd, j.usd / (1 + j.usd_24h_change / 100), Date.now(), true, 0);
}

async function krxClose(code, d8, KRC) {
  /* 12/10 수정: 15:31 무렵엔 동시호가 체결(15:30 봉)이 아직 없어 15:19 가격이 종가로 굳던 문제 → 15:30 봉이 있을 때만 확정 저장('@코드' 표시) */
  const v = (KRC[d8] || {})[code];
  if (v && (KRC[d8] || {})['@' + code]) return v;
  const mj = await getJ(A + '/chart/domestic/item/' + code + '/minute?startDateTime=' + d8 + '1500&endDateTime=' + d8 + '1530');
  const bars = (Array.isArray(mj) ? mj : []).map((x) => [String(x.localDateTime || '').slice(0, 12), num(x.currentPrice != null ? x.currentPrice : x.closePrice)])
    .filter((b) => b[0] <= d8 + '1530' && b[1]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  if (!bars.length) return null;
  const k = kst(Date.now());
  const last = bars[bars.length - 1];
  if (last[0] === d8 + '1530' && k.d8 + k.hm.replace(':', '') >= d8 + '1531') { KRC[d8] = KRC[d8] || {}; KRC[d8][code] = last[1]; KRC[d8]['@' + code] = 1; }
  return last[1];
}

async function fixRegular(code, items, RAWJ, KRC) {
  const k = kst(Date.now()), hm = k.hm, it = items[code];
  if (!it) return;
  const today = k.ymd;
  const j = await getJ(M + '/stock/' + code + '/price?pageSize=4&page=1');
  let rows = Array.isArray(j) ? j : (j.priceInfos || []);
  const tradedToday = rows.some((x) => String(x.localTradedAt || '').slice(0, 10) === today);
  const setE = (reg) => { if (RAWJ[code] && KR_EXT.has(code)) { const e = extInfo(RAWJ[code], true, reg); if (e) it.e = e; } };
  if (hm < '09:00' || k.wd > 4 || !tradedToday) {
    rows = rows.slice().sort((a, b) => (String(a.localTradedAt) < String(b.localTradedAt) ? 1 : -1));
    const cur = num((RAWJ[code] || {}).closePrice);
    const past = rows.filter((x) => String(x.localTradedAt || '').slice(0, 10) < today);
    if (past.length >= 2) {
      const k1 = await krxClose(code, String(past[0].localTradedAt).slice(0, 10).replace(/-/g, ''), KRC);
      const k0 = await krxClose(code, String(past[1].localTradedAt).slice(0, 10).replace(/-/g, ''), KRC);
      if (k1 && k0) {
        const chg = k1 - k0, ds = String(past[0].localTradedAt).slice(0, 10);
        Object.assign(it, { v: fmt(k1, 0), p: sgn(chg / k0 * 100), d: sgn(chg, 0), t: ds.slice(5, 7) + '/' + ds.slice(8, 10) + ' 종가' });
        setE(k1);
        return;
      }
    }
    let row = past.find((x) => cur != null && num(x.closePrice) === cur), price, chg, ratio;
    if (row) {
      price = num(row.closePrice); chg = num(row.compareToPreviousClosePrice); ratio = num(row.fluctuationsRatio);
      const f = ftypeOf(row);
      if (price == null || chg == null) return;
      chg = isDn(f) ? -Math.abs(chg) : isUp(f) ? Math.abs(chg) : chg;
      ratio = ratio == null ? (price !== chg ? chg / (price - chg) * 100 : 0) : isDn(f) ? -Math.abs(ratio) : isUp(f) ? Math.abs(ratio) : ratio;
    } else if (past.length && cur) {
      const r0 = past[0], c0 = num(r0.closePrice); let d0 = num(r0.compareToPreviousClosePrice);
      const f = ftypeOf(r0);
      if (c0 == null || d0 == null) return;
      d0 = isDn(f) ? -Math.abs(d0) : isUp(f) ? Math.abs(d0) : d0;
      const base = c0 - d0;
      if (!base) return;
      price = cur; chg = cur - base; ratio = chg / base * 100; row = r0;
    } else return;
    const ds = String(row.localTradedAt).slice(0, 10);
    Object.assign(it, { v: fmt(price, 0), p: sgn(ratio), d: sgn(chg, 0), t: ds.slice(5, 7) + '/' + ds.slice(8, 10) + ' 종가' });
    setE(price);
  } else if (hm >= '15:30') {
    it.t = k.md + ' 종가';
    if (hm < '15:40') { if (hm >= '15:31') await krxClose(code, k.d8, KRC); return; }
    const cur = num(it.v), dd = num(it.d);
    if (cur == null || dd == null) return;
    const prev = cur - dd, price = await krxClose(code, k.d8, KRC);
    if (!price || !prev) return;
    const chg = price - prev;
    Object.assign(it, { v: fmt(price, 0), p: sgn(chg / prev * 100), d: sgn(chg, 0) });
    setE(price);
  }
}

function buildHist(now, items, prev, KRC) {
  const k = kst(now), day = k.ymd, hm = k.hm;
  let h = { d: day, KOSPI: [], KOSDAQ: [] };
  const old = (prev && prev.hist) || {};
  if (old.d === day) h = { d: day, KOSPI: old.KOSPI || [], KOSDAQ: old.KOSDAQ || [] };
  if (k.wd < 5 && hm >= '09:00' && hm <= '15:40') {
    for (const key of ['KOSPI', 'KOSDAQ']) {
      const it = items[key] || {}, v = it.v ? num(it.v) : null;
      if (v != null && String(it.t || '').includes('현재') && (!h[key].length || h[key][h[key].length - 1][0] !== hm)) h[key].push([hm, v]);
      h[key] = h[key].slice(-120);
    }
  }
  const ds = Object.keys(KRC).sort().slice(-12);
  h.krc = Object.fromEntries(ds.map((d) => [d, KRC[d]]));
  return h;
}
export { KST_MS, UA };
