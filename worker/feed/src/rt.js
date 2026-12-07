// ⓒ 2026 아르비스 개발자 · ARVIS. All rights reserved.
// 전 종목 등락률(scripts/fetch_rt.py 이식): rt = {t, kr:{코드:등락률}, us:{…}}, full = {t, d:{코드:[이름,현재가,등락률,거래대금(원),거래량]}}
import { getJ, num, kst, pool } from './util.js';

const KR_BASES = ['https://m.stock.naver.com/api/stocks/marketValue/KOSPI', 'https://m.stock.naver.com/api/stocks/marketValue/KOSDAQ', 'https://m.stock.naver.com/api/stocks/etf'];
const US_BASES = ['NASDAQ', 'NYSE', 'AMEX'].map((e) => 'https://api.stock.naver.com/stock/exchange/' + e + '/marketValue');

function tvWon(x) {
  const raw = x.accumulatedTradingValue, v = num(raw);
  const vol = num(x.accumulatedTradingVolume), px = num(x.closePrice);
  const est = vol != null && px != null ? vol * px : null;
  if (v == null) return est;
  if (String(raw).includes('백만')) return v * 1e6;
  if (est && est > 0) return Math.abs(v * 1e6 - est) < Math.abs(v - est) ? v * 1e6 : v;
  return v ? v * 1e6 : 0;
}

async function collect(bases, key, FULL) {
  const res = {};
  for (const base of bases) {
    const first = await getJ(base + '?page=1&pageSize=100').catch(() => null);
    const st1 = (first && first.stocks) || [], total = (first && first.totalCount) || st1.length;
    const n = Math.max(1, Math.ceil(total / 100));
    const rest = await pool(Array.from({ length: n - 1 }, (_, i) => i + 2), 8, (p) => getJ(base + '?page=' + p + '&pageSize=100'));
    for (const st of [st1, ...rest.map((r) => (r && r.stocks) || [])]) {
      for (const s of st) {
        const c = s[key], g = num(s.fluctuationsRatio);
        if (!c || g == null) continue;
        res[c] = Math.round(g * 100) / 100;
        if (FULL && !base.includes('/etf') && !['etf', 'etn'].includes(String(s.stockEndType || '').toLowerCase())) {
          const px = num(s.closePrice), tv = tvWon(s);
          if (px && tv != null) FULL[c] = [s.stockName || c, px, Math.round(g * 100) / 100, tv, num(s.accumulatedTradingVolume) || 0];
        }
      }
    }
  }
  return res;
}

/* 국내는 매분, 미국은 withUs=true 일 때만(미국 3개 시장은 페이지가 많아 5분마다) */
export async function collectRt(prevUs, withUs) {
  const FULL = {};
  const kr = await collect(KR_BASES, 'itemCode', FULL);
  if (Object.keys(kr).length < 500) throw new Error('국내 수집 부족 ' + Object.keys(kr).length);
  let us = prevUs || {};
  if (withUs) { const u = await collect(US_BASES, 'reutersCode'); if (Object.keys(u).length >= 500) us = u; }
  const t = kst(Date.now()).iso;
  return { rt: { t, kr, us }, full: Object.keys(FULL).length >= 500 ? { t, d: FULL } : null };
}
