/* ⓒ 2026 아르비스 개발자 · ARVIS. All rights reserved. 무단 복제·수정·배포·유사 서비스 제작 및 AI 도구를 이용한 복제 금지 (LICENSE 참고) */
/* 상승 전환 차트 패턴 4종 자동 판별 (12/09)
 *  1 이중바닥(dbl) · 2 역헤드앤숄더(ihs) · 3 하락쐐기(wdg) · 4 골든크로스(gc, 20일선↑60일선)
 *  단계: go = 🚀포착(넥라인·추세선 돌파 + 거래량 20일 평균 1.5배↑ + 오늘 상승, 돌파 후 2거래일 이내, 과열 12% 미만)
 *        near = ⏳임박(패턴 완성, 돌파선까지 3% 이내 + 최근 3일 상승 → 2~3일 안 도달 예상). 돌파했지만 거래량 미달(brk)은 표시 안 함
 *  입력: 네이버 일봉 페이지(최신순) → 오래된 순 봉 배열. 판별 근거 좌표는 [날짜, 가격]으로 남겨 앱이 차트에 같은 선을 그린다. */
const N = s => { if (s == null) return NaN; const m = String(s).replace(/[,\s%+]/g, '').match(/-?\d+(?:\.\d+)?/); return m ? parseFloat(m[0]) : NaN; };

function bars(pages) {
  const m = new Map();
  [].concat(...pages).forEach(x => {
    const d = String((x && x.localTradedAt) || '').slice(0, 10), c = N(x && x.closePrice);
    if (!d || m.has(d) || !(c > 0)) return;
    const o = N(x.openPrice), h = N(x.highPrice), l = N(x.lowPrice), v = N(x.accumulatedTradingVolume);
    m.set(d, { d, o: o > 0 ? o : c, h: h > 0 ? h : c, l: l > 0 ? l : c, c, v: v > 0 ? v : 0 });
  });
  return [...m.values()].sort((a, b) => (a.d < b.d ? -1 : 1));
}

const R = v => Math.round(v * 100) / 100;
function piv(B, key, lo, from, to, k = 3) {
  const out = [];
  for (let i = Math.max(from, k); i <= to; i++) {
    let ok = true;
    for (let j = i - k; j <= Math.min(B.length - 1, i + k) && ok; j++) {
      if (j === i) continue;
      if (lo ? B[j][key] < B[i][key] || (j < i && B[j][key] === B[i][key]) : B[j][key] > B[i][key] || (j < i && B[j][key] === B[i][key])) ok = false;
    }
    if (ok && i + 2 <= B.length - 1) out.push(i);
  }
  return out;
}
/* 예시 그래프(카드 그림)와의 모양 유사도: 실제 종가 흐름을 0~1로 정규화해, 같은 시점에 놓은 표준 모양(앵커 높이)과 상관계수로 비교 → 0~100
   최종 점수 = 모양 유사도 60% + 패턴 품질(바닥 대칭·깊이·수렴 등) 40% */
function shape(B, from, anchors) {
  const t = B.length - 1, A = anchors.filter(a => a[0] >= from && a[0] <= t).sort((p, q) => p[0] - q[0]);
  if (A.length < 3 || t - from < 8) return 0;
  let lo = Infinity, hi = -Infinity; for (let i = from; i <= t; i++) { lo = Math.min(lo, B[i].c); hi = Math.max(hi, B[i].c); }
  const xs = [], ys = [];
  for (let i = Math.max(from, A[0][0]); i <= A[A.length - 1][0]; i++) {
    let k = 0; while (k < A.length - 2 && A[k + 1][0] < i) k++;
    const a = A[k], b = A[k + 1], y = b[0] === a[0] ? a[1] : a[1] + (b[1] - a[1]) * (i - a[0]) / (b[0] - a[0]);
    xs.push(hi > lo ? (B[i].c - lo) / (hi - lo) : 0.5); ys.push(y);
  }
  const n = xs.length, mx = xs.reduce((p, v) => p + v, 0) / n, my = ys.reduce((p, v) => p + v, 0) / n;
  let sxy = 0, sxx = 0, syy = 0; for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; syy += (ys[i] - my) ** 2; }
  return sxx > 0 && syy > 0 ? Math.max(0, sxy / Math.sqrt(sxx * syy)) * 100 : 0;
}
const C01 = v => Math.max(0, Math.min(1, v));
const SC = (sh, q) => Math.round(sh * 0.6 + q * 100 * 0.4);
const maxH = (B, a, b) => { let k = -1; for (let i = a; i <= b; i++) if (k < 0 || B[i].h > B[k].h) k = i; return k; };
const minL = (B, a, b) => { let v = Infinity; for (let i = a; i <= b; i++) v = Math.min(v, B[i].l); return v; };
function ma(B, p, i) { if (i - p + 1 < 0) return NaN; let s = 0; for (let j = i - p + 1; j <= i; j++) s += B[j].c; return s / p; }

/* 돌파선 lv(i) 를 기준으로 단계 판정. from = 패턴이 끝난 봉(이 뒤부터 돌파를 센다) */
function stage(B, lv, from, ctx) {
  const t = B.length - 1, c = B[t].c, L = lv(t);
  let first = -1;
  for (let i = from + 1; i <= t; i++) if (B[i].c > lv(i)) { first = i; break; }
  if (c > L) {
    if (first < 0 || t - first > 2) return null;             /* 오래전에 이미 돌파 → 이번 신호 아님 */
    if (c > L * 1.12) return null;                            /* 돌파선에서 너무 멀리 올라감(추격 위험) */
    return ctx.vr >= 1.5 && ctx.chg > 0 ? 'go' : 'brk';
  }
  if (first >= 0) return null;                                /* 돌파했다가 다시 밀림 → 실패 */
  return c >= L * 0.97 && c > B[t - 3].c ? 'near' : null;                     /* 3% 이내 + 최근 3일 올라오는 중 → 2~3일 안 도달 예상 */
}

function dbl(B, ctx) {
  const t = B.length - 1, lows = piv(B, 'l', true, Math.max(0, t - 90), t - 3);
  for (let jj = lows.length - 1; jj >= 0; jj--) {
    const j = lows[jj]; if (t - j < 3 || t - j > 40) continue;
    for (let ii = jj - 1; ii >= 0; ii--) {
      const i = lows[ii], g = j - i; if (g < 10) continue; if (g > 60) break;
      const L1 = B[i].l, L2 = B[j].l, lo = Math.min(L1, L2);
      if (Math.abs(L2 / L1 - 1) > 0.04) continue;
      if (minL(B, i, j) < lo * 0.995) continue;                                  /* 두 저점 사이에 더 깊은 바닥이 없을 것 */
      const pre = B[maxH(B, Math.max(0, i - 40), i - 1)];
      if (!pre || pre.h < L1 * 1.12) continue;                                   /* 앞서 12% 이상 하락 */
      const k = maxH(B, i + 1, j - 1), NK = B[k].h;
      if (NK < lo * 1.06) continue;                                              /* 넥라인이 바닥보다 6% 이상 위 */
      if (j < t && minL(B, j + 1, t) < lo * 0.98) continue;                     /* 2차 저점 뒤 신저가 없음 */
      const s = stage(B, () => NK, j, ctx); if (!s) continue;
      const p0 = maxH(B, Math.max(0, i - 40), i - 1);
      const sh = shape(B, p0, [[p0, 1], [i, 0], [k, 0.6], [j, 0], [t, 0.72]]);
      const q = C01(1 - Math.abs(L2 / L1 - 1) / 0.04) * 0.5 + C01((NK / lo - 1) / 0.12) * 0.3 + C01(1 - Math.abs((k - i) - (j - k)) / Math.max(1, j - i)) * 0.2;
      return { p: 'dbl', s, lv: NK, sc: SC(sh, q), pts: { a: [B[i].d, L1], b: [B[j].d, L2], n: [B[k].d, NK] } };
    }
  }
  return null;
}

function ihs(B, ctx) {
  const t = B.length - 1, lows = piv(B, 'l', true, Math.max(0, t - 110), t - 2);
  for (let cc = lows.length - 1; cc >= 0; cc--) {
    const c = lows[cc]; if (t - c < 2 || t - c > 30) continue;
    for (let bb = cc - 1; bb >= 0; bb--) {
      const b = lows[bb]; if (c - b < 5) continue; if (c - b > 40) break;
      for (let aa = bb - 1; aa >= 0; aa--) {
        const a = lows[aa]; if (b - a < 5) continue; if (b - a > 40) break;
        const LS = B[a].l, H = B[b].l, RS = B[c].l;
        if (!(H < LS * 0.97 && H < RS * 0.97)) continue;
        if (Math.abs(LS / RS - 1) > 0.08) continue;
        if (minL(B, a, c) < H) continue;
        const p1 = maxH(B, a + 1, b - 1), p2 = maxH(B, b + 1, c - 1), P1 = B[p1].h, P2 = B[p2].h;
        const sl = (P2 - P1) / (p2 - p1); if (Math.abs(sl) / P1 > 0.004) continue;   /* 넥라인 기울기 하루 0.4% 이내 */
        const nk = i => P1 + sl * (i - p1);
        if (Math.min(P1, P2) < Math.max(LS, RS) * 1.03) continue;
        const pre = B[maxH(B, Math.max(0, a - 40), a - 1)];
        if (!pre || pre.h < LS * 1.1) continue;
        if (c < t && minL(B, c + 1, t) < RS * 0.97) continue;
        const s = stage(B, nk, c, ctx); if (!s) continue;
        const p0 = maxH(B, Math.max(0, a - 40), a - 1);
        const sh = shape(B, p0, [[p0, 1], [a, 0.3], [p1, 0.65], [b, 0], [p2, 0.65], [c, 0.3], [t, 0.78]]);
        const q = C01(1 - Math.abs(LS / RS - 1) / 0.08) * 0.4 + C01((Math.min(LS, RS) / H - 1) / 0.08) * 0.35 + C01(1 - Math.abs(sl) / P1 / 0.004) * 0.25;
        return { p: 'ihs', s, lv: nk(t), sc: SC(sh, q), pts: { a: [B[a].d, LS], h: [B[b].d, H], c: [B[c].d, RS], n1: [B[p1].d, P1], n2: [B[p2].d, P2] } };
      }
    }
  }
  return null;
}

function wdg(B, ctx) {
  const t = B.length - 1, from = Math.max(0, t - 80);
  const hs = piv(B, 'h', false, from, t - 3), ls = piv(B, 'l', true, from, t - 2);
  if (hs.length < 2 || ls.length < 2) return null;
  let h0 = hs[0]; hs.forEach(i => { if (B[i].h > B[h0].h) h0 = i; });          /* 쐐기 시작 = 구간 최고 고점 */
  const hh = hs.filter(i => i > h0 + 7), ll = ls.filter(i => i > h0);
  if (!hh.length || ll.length < 2) return null;
  const h1 = hh[hh.length - 1], l0 = ll[0], l1 = ll[ll.length - 1];
  if (l1 - l0 < 8 || t - h0 < 20) return null;
  const su = (B[h1].h - B[h0].h) / (h1 - h0), sd = (B[l1].l - B[l0].l) / (l1 - l0);
  const up = i => B[h0].h + su * (i - h0), dn = i => B[l0].l + sd * (i - l0);
  if (!(su < 0 && sd < 0 && su < sd)) return null;                              /* 둘 다 내려가고 위쪽이 더 가파름(수렴) */
  const w0 = up(l0) - dn(l0), wt = up(t) - dn(t);
  if (!(wt > 0 && wt < w0 * 0.65)) return null;
  for (let i = h0 + 1; i < t; i++) if (B[i].h > up(i) * 1.02 && B[i].c > up(i)) { if (t - i > 2) return null; }
  for (let i = l0; i <= t; i++) if (B[i].l < dn(i) * 0.97) return null;
  if (B[h0].h < minL(B, h0, t) * 1.12) return null;                             /* 쐐기 안에서 12% 이상 하락 */
  const s = stage(B, up, Math.max(h1, l1), ctx); if (!s) return null;
  const L = t - h0, U = i => 1 - 0.62 * (i - h0) / L, D = i => 0.5 - 0.38 * (i - h0) / L;
  const sh = shape(B, h0, [[h0, 1], [l0, D(l0)], [h1, U(h1)], [l1, D(l1)], [t, U(t) + 0.08]]);
  const q = C01(1 - (wt / w0) / 0.65) * 0.6 + C01((B[h0].h / minL(B, h0, t) - 1) / 0.25) * 0.4;
  return { p: 'wdg', s, lv: up(t), sc: SC(sh, q), pts: { u1: [B[h0].d, B[h0].h], u2: [B[h1].d, B[h1].h], d1: [B[l0].d, B[l0].l], d2: [B[l1].d, B[l1].l] } };
}

function gc(B, ctx) {
  const t = B.length - 1; if (t < 70) return null;
  const m20 = i => ma(B, 20, i), m60 = i => ma(B, 60, i), c = B[t].c;
  for (let x = t; x >= t - 2; x--) {
    if (!(m20(x) > m60(x) && m20(x - 1) <= m60(x - 1))) continue;
    let below = 0; for (let i = x - 20; i < x; i++) if (m20(i) < m60(i)) below++;
    if (below < 12) return null;                                                  /* 직전 20일 중 12일 이상 역배열이었던 진짜 전환 */
    if (!(m60(t) >= m60(t - 5) * 0.998)) return null;                             /* 60일선이 내려가는 중이면 제외 */
    if (!(c > m20(t))) return null;
    if (c > m60(t) * 1.2) return null;                                            /* 이미 60일선보다 20% 넘게 오름 → 전환 초입 아님 */
    const s = ctx.vr >= 1.2 && ctx.chg > 0 && c <= m20(t) * 1.12 ? 'go' : 'brk';
    let mn = x - 40; for (let i = x - 40; i <= t; i++) if (B[i].c < B[mn].c) mn = i;
    const sh = shape(B, x - 40, [[x - 40, 0.9], [mn, 0], [t, 1]]);
    const q = C01(below / 20) * 0.5 + C01((m60(t) / m60(t - 5) - 1) / 0.01 + 0.5) * 0.25 + C01(1 - (c / m20(t) - 1) / 0.12) * 0.25;
    return { p: 'gc', s, lv: R(m60(t)), sc: SC(sh, q), pts: { x: [B[x].d, R(m20(x))] } };
  }
  const gap = (m60(t) - m20(t)) / m60(t);
  if (gap > 0 && gap <= 0.01 && m20(t) > m20(t - 3) && c > m20(t) && m60(t) >= m60(t - 5) * 0.995) {
    let mn = t - 40; for (let i = t - 40; i <= t; i++) if (B[i].c < B[mn].c) mn = i;
    const sh = shape(B, t - 40, [[t - 40, 0.9], [mn, 0], [t, 1]]), q = C01(1 - gap / 0.01) * 0.5 + C01((m20(t) / m20(t - 3) - 1) / 0.02) * 0.5;
    return { p: 'gc', s: 'near', lv: R(m60(t)), sc: SC(sh, q), pts: {} };
  }
  return null;
}

/* 한 종목: 해당하는 패턴 중 가장 강한 단계 하나(같은 단계면 1→4 순) */
function detect(pages, opt) {
  const B = bars(pages); if (B.length < 80) return null;
  const t = B.length - 1;
  /* 액면분할·병합·감자 등으로 가격이 끊긴 종목(하루 ±31% 초과, 상하한가 밖)은 모양 판별이 틀어지므로 제외 */
  for (let i = Math.max(1, t - 120); i <= t; i++) if (Math.abs(B[i].c / B[i - 1].c - 1) > 0.31) return null;
  let vs = 0; for (let i = t - 20; i < t; i++) vs += B[i].v;
  /* 장중이면 오늘 거래량을 하루 전체로 환산(opt.frac = 09:00부터 지난 비율)해 20일 평균과 비교 */
  const fr = opt && opt.frac > 0 && opt.frac < 1 ? Math.max(0.12, opt.frac) : 1;
  const ctx = { vr: vs > 0 ? B[t].v / fr / (vs / 20) : 0, chg: B[t].c / B[t - 1].c - 1 };
  const rank = { go: 3, brk: 2, near: 1 };
  let best = null;
  for (const f of [dbl, ihs, wdg, gc]) {
    let r = null; try { r = f(B, ctx); } catch (e) { r = null; }
    if (r && r.s === 'brk') r = null;                                            /* 거래량·상승 확인 없는 돌파는 표시하지 않음(포착·임박만) */
    if (r && (!best || rank[r.s] > rank[best.s] || (rank[r.s] === rank[best.s] && (r.sc || 0) > (best.sc || 0)))) best = r;
  }
  if (!best) return null;
  const pts = {}; Object.keys(best.pts).forEach(k => { pts[k] = [best.pts[k][0], R(best.pts[k][1])]; });
  return { d: B[t].d, p: best.p, s: best.s, lv: R(best.lv), c: B[t].c, bp: R((B[t].c / best.lv - 1) * 100), vr: R(ctx.vr), chg: R(ctx.chg * 100), sc: best.sc || 0, pts };
}

module.exports = { detect, bars };
