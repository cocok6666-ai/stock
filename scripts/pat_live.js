#!/usr/bin/env node
/* ⓒ 2026 아르비스 개발자 · ARVIS. All rights reserved. 무단 복제·수정·배포·유사 서비스 제작 및 AI 도구를 이용한 복제 금지 (LICENSE 참고) */
/* 실시간 상승 전환 패턴 포착 (12/09) — 평일 09:05~15:30, 시세 수집 루프에서 3분마다
 * 전 종목 일봉(오늘 진행 중인 봉 포함)으로 4패턴 판별 → 처음 잡힌 시각을 남겨 data 브랜치 pat_live.json 에 게시
 * 지난 날 일봉(2·3쪽)은 하루 한 번만 받아 /tmp 에 보관, 이후엔 1쪽(최근 60일)만 다시 받는다.
 * 사용: node scripts/pat_live.js /tmp/pat_live.json */
const fs = require('fs');
const Pat = require('./pattern.js');
const OUT = process.argv[2] || '/tmp/pat_live.json', CACHE = '/tmp/pat_cache.json';
const H = { 'User-Agent': 'Mozilla/5.0' };
const get1 = u => fetch(u, { headers: H, signal: AbortSignal.timeout(12000) }).then(r => r.ok ? r.json() : null).catch(() => null);
const get = async u => (await get1(u)) || (await new Promise(r => setTimeout(r, 600)), get1(u));   /* 한 번 재시도 */
let GOT = 0;
async function pool(a, fn, n = 16) { const out = new Array(a.length); let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < a.length) { const k = i++; out[k] = await fn(a[k]); } })); return out; }
(async () => {
  const k = new Date(Date.now() + 9 * 3600e3).toISOString(), day = k.slice(0, 10), hm = k.slice(11, 16);
  const u = JSON.parse(fs.readFileSync('stocks.json', 'utf8')).kr.filter(x => (x[2] === 'P' || x[2] === 'D') && x[4] >= 5 && !/스팩|SPAC/i.test(x[1]));
  let C = {}; try { C = JSON.parse(fs.readFileSync(CACHE, 'utf8')); if (C.day !== day) C = {}; } catch (e) {}
  C.day = day; C.p = C.p || {};
  let S = {}; try { S = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch (e) {}
  if (S.d !== day) S = { d: day, first: {} };
  const mins = (+hm.slice(0, 2) * 60 + +hm.slice(3)) - 540, frac = Math.min(1, Math.max(0, mins / 390));
  const r = await pool(u, async x => {
    const B = 'https://m.stock.naver.com/api/stock/' + x[0] + '/price?pageSize=60&page=';
    let old = C.p[x[0]];
    if (!old) { const pg = await Promise.all([2, 3].map(p => get(B + p))); if (pg.every(Array.isArray)) old = C.p[x[0]] = pg; }
    const p1 = await get(B + 1);
    if (!Array.isArray(p1) || !old) return null;
    GOT++;
    try { return Pat.detect([p1].concat(old), { frac }); } catch (e) { return null; }
  });
  fs.writeFileSync(CACHE + '.tmp', JSON.stringify(C)); fs.renameSync(CACHE + '.tmp', CACHE);
  /* 한 번 잡힌 종목은 그날 목록에서 빼지 않는다(12/09): 지금 조건을 벗어나면 마지막으로 잡혔던 값으로 남기고 '조건 이탈' 시각만 표시
     행: [코드, 이름, 시장, 패턴, 단계, 돌파선, 돌파선 대비%, 거래량 배수, 오늘%, 근거 좌표, 처음 잡힌 시각, 임박 시각, 유사도, 포착가, 이탈 시각] */
  S.keep = S.keep || {};
  const rows = [], rk = { go: 0, near: 1 }, now = {};
  u.forEach((x, i) => {
    const v = r[i]; if (!v || v.d !== day) return;
    const f = S.first[x[0]] = S.first[x[0]] || {};
    if (!f[v.s]) { f[v.s] = hm; f[v.s + 'p'] = v.c; }           /* 이 단계로 처음 잡힌 시각·그때 가격(CT 자동 담기 매수가) */
    const st = f.go ? 'go' : v.s;                                  /* 한 번 포착(go)됐으면 포착으로 유지 */
    const row = [x[0], x[1], x[2] || '', v.p, st, v.lv, v.bp, v.vr, v.chg, v.pts, f[st], f.near && st === 'go' ? f.near : '', v.sc, f[st + 'p'] || v.c, ''];
    S.keep[x[0]] = row; now[x[0]] = 1; rows.push(row);
  });
  Object.keys(S.keep).forEach(c => { if (now[c]) return; const k = S.keep[c]; if (!k[14]) k[14] = hm; rows.push(k); });   /* 지금은 조건 밖 → 이탈 시각 표시 */
  rows.sort((a, b) => rk[a[4]] - rk[b[4]] || (a[14] ? 1 : 0) - (b[14] ? 1 : 0) || b[12] - a[12] || b[7] - a[7]);
  S.t = hm; S.fin = hm >= '15:30' ? 1 : 0; S.ok = GOT; S.n = u.length; S.rows = rows;
  fs.writeFileSync(OUT + '.tmp', JSON.stringify(S)); fs.renameSync(OUT + '.tmp', OUT);   /* 게시 중 반쪽 파일 방지 */
  console.log('실시간 패턴', hm, '포착', rows.filter(x => x[4] === 'go').length, '임박', rows.filter(x => x[4] === 'near').length, '/', S.ok);
})();
