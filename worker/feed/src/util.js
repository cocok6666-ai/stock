// ⓒ 2026 아르비스 개발자 · ARVIS. All rights reserved.
export const UA = {
  'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/124 Mobile Safari/537.36',
  Accept: 'application/json,text/plain,*/*',
  Referer: 'https://m.stock.naver.com/',
};
export const KST_MS = 9 * 3600e3;

/* 모든 외부 조회에 시간 제한(멈춤 방지) + 1회 재시도 */
export async function getJ(url, tries = 2, ms = 12000) {
  let last;
  for (let i = 0; i < tries; i++) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), ms);
    try {
      /* 12/10: 네이버 응답이 중간 캐시에서 묵은 값으로 오는 일(삼성전자 종가 188,200 vs 실제 186,900) → 매번 다른 주소 + no-cache */
      const u = url + (url.includes('?') ? '&' : '?') + '_=' + Date.now();
      const r = await fetch(u, { headers: { ...UA, 'Cache-Control': 'no-cache', Pragma: 'no-cache' }, signal: ac.signal, cf: { cacheTtl: 0, cacheEverything: false } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return JSON.parse(await r.text());
    } catch (e) {
      last = e;
    } finally {
      clearTimeout(t);
    }
  }
  throw last || new Error('fetch failed');
}
export function num(s) {
  if (s == null) return null;
  const v = parseFloat(String(s).replace(/,/g, '').replace(/\+/g, '').replace(/%/g, '').replace(/−/g, '-').trim());
  return isFinite(v) ? v : null;
}
const NF = {};
export function fmt(x, nd = 2) {
  const f = NF[nd] || (NF[nd] = new Intl.NumberFormat('en-US', { minimumFractionDigits: nd, maximumFractionDigits: nd }));
  return f.format(x);
}
export function sgn(x, nd = 2) {
  return (x > 0 ? '+' : x < 0 ? '-' : '') + fmt(Math.abs(x), nd);
}
/* KST 시각 정보 */
export function kst(t) {
  const d = new Date(t + KST_MS), iso = d.toISOString();
  return {
    ymd: iso.slice(0, 10), d8: iso.slice(0, 10).replace(/-/g, ''), hm: iso.slice(11, 16), md: iso.slice(5, 7) + '/' + iso.slice(8, 10),
    wd: (d.getUTCDay() + 6) % 7,                 // 월=0 … 일=6 (파이썬 weekday와 같음)
    iso: iso.slice(0, 19) + '+09:00',
    hmn: d.getUTCHours() * 100 + d.getUTCMinutes(),
  };
}
export async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; try { out[k] = await fn(items[k]); } catch (e) { out[k] = null; } }
  }));
  return out;
}
