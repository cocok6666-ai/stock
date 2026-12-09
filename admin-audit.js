/* ⓒ 2026 아르비스 개발자 · ARVIS. All rights reserved. 무단 복제·수정·배포·유사 서비스 제작 및 AI 도구를 이용한 복제 금지 (LICENSE 참고) */
/* 관리자 점검 엔진 — 분석점검(종목분석 시스템) · 운영점검(자료 수집·예약 시스템)
   브라우저에서 공개 데이터만 읽어 점검한다. 코드를 직접 고치지는 않고, 문제·원인·권장 조치를 만든다. */
(function (root) {
  'use strict';
  var REPO = 'cocok6666-ai/stock', RAW = 'https://raw.githubusercontent.com/' + REPO + '/', API = 'https://api.github.com/repos/' + REPO + '/';
  var IS_NODE = typeof window === 'undefined';
  var HDR = { Accept: 'application/vnd.github+json' };
  if (IS_NODE && typeof process !== 'undefined' && process.env && process.env.GH_TOKEN) HDR.Authorization = 'Bearer ' + process.env.GH_TOKEN;

  /* ---------- 공통 ---------- */
  function kstNow() { return new Date(Date.now() + 9 * 3600e3); }            // UTC getter로 KST 값을 읽는다
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(d) { return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
  function fmtAge(ms) {
    if (!isFinite(ms)) return '—';
    var m = Math.round(ms / 60000);
    if (m < 1) return '방금'; if (m < 60) return m + '분 전';
    var h = Math.floor(m / 60); if (h < 48) return h + '시간 ' + (m % 60) + '분 전';
    return Math.floor(h / 24) + '일 전';
  }
  function fmtT(t) { if (!t) return '—'; var d = new Date(+t + 9 * 3600e3); return pad(d.getUTCMonth() + 1) + '/' + pad(d.getUTCDate()) + ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()); }
  function J(url, ms, opt) {
    var ac = new AbortController(), tm = setTimeout(function () { ac.abort(); }, ms || 15000), t0 = Date.now();
    var o = { cache: 'no-store', signal: ac.signal }; if (opt) for (var k in opt) o[k] = opt[k];
    return fetch(url, o).then(function (r) {
      var ms2 = Date.now() - t0;
      if (!r.ok) { var e = new Error('HTTP ' + r.status); e.status = r.status; e.ms = ms2; e.hdr = r.headers; throw e; }
      return r.text().then(function (tx) { var j = null; try { j = JSON.parse(tx); } catch (x) { } return { j: j, text: tx, ms: ms2, hdr: r.headers }; });
    }).finally(function () { clearTimeout(tm); });
  }
  function fnd(sev, area, title, detail, fix, act) { return { sev: sev, area: area, title: title, detail: detail || '', fix: fix || '', act: act || null }; }
  function score(f) { var b = 0, w = 0; f.forEach(function (x) { if (x.sev === 'bad') b++; else if (x.sev === 'warn') w++; }); return Math.max(0, 100 - b * 18 - w * 6); }
  function summarize(f) { var c = { bad: 0, warn: 0, ok: 0, info: 0 }; f.forEach(function (x) { c[x.sev]++; }); return c; }

  /* 직전 거래일 계산 (공휴일 정보 없음 → 평일만 판단) */
  function lastWeekday(dUtc) { var d = new Date(dUtc.getTime()); while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d = new Date(d.getTime() - 864e5); return d; }
  function expectedKrAsof() {
    var n = kstNow(), mins = n.getUTCHours() * 60 + n.getUTCMinutes(), wd = n.getUTCDay(), base = n;
    if (wd >= 1 && wd <= 5 && mins >= 15 * 60 + 12) return ymd(n);
    var p = new Date(n.getTime() - 864e5); return ymd(lastWeekday(p));
  }
  function etParts() {
    var f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short' });
    var p = {}; f.formatToParts(new Date()).forEach(function (x) { p[x.type] = x.value; });
    return { y: +p.year, m: +p.month, d: +p.day, h: (+p.hour) % 24, mi: +p.minute, wd: p.weekday };
  }
  function expectedUsAsof() {
    var e = etParts(), wk = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 0 }[e.wd], mins = e.h * 60 + e.mi;
    var d = new Date(Date.UTC(e.y, e.m - 1, e.d));
    if (wk >= 1 && wk <= 5 && mins >= 15 * 60 + 52) return ymd(d);
    return ymd(lastWeekday(new Date(d.getTime() - 864e5)));
  }

  /* ---------- 리소스 로더 ---------- */
  var _rj = null;
  function loadResearch() {
    if (root.SaPro) return Promise.resolve(root.SaPro);
    if (IS_NODE) return Promise.resolve(require('./research.js'));
    if (_rj) return _rj;
    _rj = new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = 'research.js?_=' + Date.now(); s.onload = function () { res(root.SaPro); }; s.onerror = function () { rej(new Error('research.js 로드 실패')); };
      document.head.appendChild(s);
    });
    return _rj;
  }
  /* data 브랜치 파일: 브라우저는 raw 주소, Node(점검 작업)는 raw 실패 시 git 으로 대체 */
  function dataFile(name) {
    var p = J(RAW + 'data/' + name + '?_=' + Date.now(), 12000);
    if (!IS_NODE) return p;
    return p.catch(function () {
      var cp = require('child_process'), tx;
      try { cp.execSync('git fetch -q origin +refs/heads/data:refs/remotes/origin/data', { stdio: 'ignore', timeout: 60000 }); } catch (e) { }
      tx = cp.execSync('git show origin/data:' + name, { encoding: 'utf8', maxBuffer: 1 << 26 });
      var j = null; try { j = JSON.parse(tx); } catch (e) { }
      return { j: j, text: tx, ms: 0 };
    });
  }
  function own(path) {
    if (IS_NODE) { var tx, j = null; try { tx = require('fs').readFileSync(path, 'utf8'); } catch (e) { return Promise.reject(e); } try { j = JSON.parse(tx); } catch (e) { } return Promise.resolve({ j: j, text: tx, ms: 0 }); }
    return J(path + (path.indexOf('?') > -1 ? '&' : '?') + '_=' + Date.now(), 15000);
  }

  /* ---------- 합성 가격 이력 (셀프테스트용) ---------- */
  function synth(n, kind, us) {
    var a = [], p = 100, d0 = Date.UTC(2025, 0, 2), i, day = 0, seed = 7;
    function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
    while (a.length < n) {
      var dt = new Date(d0 + day * 864e5); day++;
      if (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) continue;
      i = a.length;
      var drift = kind === 'up' ? 0.004 : kind === 'down' ? -0.004 : 0, shock = (rnd() - 0.5) * 0.03;
      var o = p * (1 + (rnd() - 0.5) * 0.01); p = Math.max(1, p * (1 + drift + shock));
      var h = Math.max(o, p) * (1 + rnd() * 0.01), l = Math.min(o, p) * (1 - rnd() * 0.01);
      a.push({ localTradedAt: ymd(dt), openPrice: o.toFixed(2), highPrice: h.toFixed(2), lowPrice: l.toFixed(2), closePrice: p.toFixed(2), accumulatedTradingVolume: String(Math.round(1e6 * (0.7 + rnd()))) });
    }
    return a.reverse();   // 네이버 형식: 최신순
  }
  function selfTest(SaPro) {
    var out = [], bad = 0;
    function t(name, fn) { var r; try { r = fn(); } catch (e) { r = '예외: ' + (e && e.message || e); } out.push({ name: name, ok: r === true, msg: r === true ? '' : String(r) }); if (r !== true) bad++; }
    var P = function (h) { return h.length ? +h[0].closePrice : NaN; };
    // 1) 단계 변환 경계
    t('별 단계 변환(6/6→5, 5/6→4, 4/6→3, 0/6→1)', function () {
      var L = SaPro.level; return (L(6, 6) === 5 && L(5, 6) === 4 && L(4, 6) === 3 && L(2, 6) === 2 && L(0, 6) === 1) || ('실제 ' + [L(6, 6), L(5, 6), L(4, 6), L(2, 6), L(0, 6)].join(','));
    });
    // 2) 시나리오별 빌드
    [['상승 추세 · 국내', 'up', false], ['하락 추세 · 국내', 'down', false], ['횡보 · 미국', 'flat', true]].forEach(function (c) {
      t(c[0] + ' 빌드 · 출력 3탭 · 별 1~5', function () {
        var h = synth(300, c[1], c[2]), o = SaPro.build({ us: c[2], price: P(h), hist: [h.slice(0, 60), h.slice(60, 120), h.slice(120, 180), h.slice(180, 240), h.slice(240)], totalInfos: [], cons: {}, deal: [], annual: null, quarter: null, now: '2026-11-27 15:10' });
        if (!o || o.length !== 3) return '출력 길이 ' + (o && o.length);
        if (!o.meta || o.meta.length !== 3) return 'meta 누락';
        for (var i = 0; i < 3; i++) { if (typeof o[i] !== 'string' || o[i].length < 50) return (i + 1) + '번째 탭 내용 비어 있음'; var m = o.meta[i]; if (m && (!(m.lv >= 1 && m.lv <= 5) || !(m.t >= 3) || m.p < 0 || m.p > m.t)) return 'meta 값 이상 ' + JSON.stringify(m); }
        return true;
      });
    });
    // 3) 같은 입력 → 같은 결과 (결정성)
    t('결정성: 같은 입력은 같은 결과', function () {
      var h = synth(260, 'up', false), mk = function () { return SaPro.build({ us: false, price: P(h), hist: [h], totalInfos: [], cons: {}, deal: [], now: '2026-11-27 15:10' }); };
      var a = mk(), b = mk(); return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] || '결과가 달라짐';
    });
    // 4) 데이터 부족·결측 내성
    t('이력 5일뿐인 신규 종목 처리', function () { var h = synth(5, 'flat', false), o = SaPro.build({ us: false, price: P(h), hist: [h], totalInfos: [], cons: {}, deal: [] }); return o.length === 3 || '실패'; });
    t('이력 없음(빈 배열) 처리', function () { var o = SaPro.build({ us: false, price: NaN, hist: [], totalInfos: [], cons: {}, deal: [] }); return o.length === 3 || '실패'; });
    t('NaN·문자 섞인 입력 내성', function () { var h = synth(120, 'up', false); h[3].closePrice = '-'; h[9].openPrice = ''; h[12].accumulatedTradingVolume = null; var o = SaPro.build({ us: false, price: P(h), hist: [h], totalInfos: [{ code: 'per', value: 'N/A' }], cons: { priceTargetMean: 'abc' }, deal: [{ bizdate: 'x', foreignerPureBuyQuant: '' }] }); return o.length === 3 || '실패'; });
    // 5) 시장 상황: 급락 이력에서 과열 경고가 없어야 함 / 급등 시 경고
    t('급등 종목(상한가 근접) 리스크 문구 출력', function () {
      var h = synth(130, 'flat', false); h[0].closePrice = String((+h[1].closePrice * 1.29).toFixed(2)); h[0].highPrice = h[0].closePrice;
      var o = SaPro.build({ us: false, price: +h[0].closePrice, hist: [h], totalInfos: [], cons: {}, deal: [], now: '2026-11-27 15:10' });
      return /상한가|급등|과열/.test(o[0]) || '급등 경고 문구 없음';
    });
    return { list: out, bad: bad };
  }

  /* ---------- 분석점검 ---------- */
  async function auditAnalysis(ctx) {
    ctx = ctx || {}; var F = [], P = function (m) { if (ctx.progress) ctx.progress(m); };
    P('데이터 읽는 중…');
    var R = await Promise.allSettled([own('stats.json'), own('ledger.json'), own('stocks.json'), own('stocks_us.json'), own('ver.json'), own('index.html'), loadResearch()]);
    var g = function (i) { return R[i].status === 'fulfilled' ? R[i].value : null; };
    var st = g(0) && g(0).j, led = g(1) && g(1).j, sk = g(2) && g(2).j, su = g(3) && g(3).j, vj = g(4) && g(4).j, ih = g(5) && g(5).text, SaPro = g(6);
    var tests = null, dist = { kr: null, us: null }, ledRows = null;

    // 1) 분석통계 게시 상태
    P('게시 상태 점검…');
    if (!st || !st.kr) F.push(fnd('bad', '게시', '분석통계(stats.json)를 읽지 못함', '파일이 없거나 형식이 달라졌습니다.', '운영점검 탭에서 screen 워크플로 실행 기록을 확인하고, 문제가 없으면 “분석통계 다시 만들기”를 실행하세요.', { k: 'dispatch', wf: 'screen.yml', label: '분석통계 다시 만들기', inputs: { mode: 'kr' } }));
    else {
      var kr = (st.meta || {}).kr || {}, us = (st.meta || {}).us || {}, ek = expectedKrAsof(), eu = expectedUsAsof();
      var ago = function (s) { var t = Date.parse(s); return isFinite(t) ? Date.now() - t : NaN; };
      if (kr.asof === ek) F.push(fnd('ok', '게시', '국내 분석통계가 최신 거래일 기준', '기준일 ' + kr.asof + ' · 게시 ' + fmtAge(ago(kr.at))));
      else F.push(fnd(kr.asof < ek ? 'warn' : 'info', '게시', '국내 분석통계 기준일이 ' + kr.asof + ' (최신 예상 ' + ek + ')', '평일 15:10 게시 전이거나 휴장일이면 정상입니다. 그렇지 않다면 게시가 누락된 것입니다.', '운영점검에서 screen 워크플로 상태를 확인하세요.', { k: 'dispatch', wf: 'screen.yml', label: '국내 분석통계 다시 만들기', inputs: { mode: 'kr' } }));
      if (us.asof === eu) F.push(fnd('ok', '게시', '미국 분석통계가 최신 거래일 기준', '기준일 ' + us.asof + ' · 게시 ' + fmtAge(ago(us.at))));
      else F.push(fnd(us.asof < eu ? 'warn' : 'info', '게시', '미국 분석통계 기준일이 ' + us.asof + ' (최신 예상 ' + eu + ')', '미국 마감 10분 전 게시 전이거나 휴장일이면 정상입니다.', '운영점검에서 screen 워크플로 상태를 확인하세요.', { k: 'dispatch', wf: 'screen.yml', label: '미국 분석통계 다시 만들기', inputs: { mode: 'us' } }));
      // 2) 커버리지
      [['국내', kr, st.kr], ['미국', us, st.us]].forEach(function (m) {
        var meta = m[1], rows = m[2] || []; if (!meta.universe) return;
        var okr = meta.ok / meta.universe;
        if (okr < 0.9) F.push(fnd('bad', '수집', m[0] + ' 분석 성공률 ' + (okr * 100).toFixed(0) + '% (' + meta.ok + '/' + meta.universe + ')', '종목 자료 수집 중 다수가 실패했습니다. 네이버 응답 형식 변경·차단 가능성이 있습니다.', '운영점검의 “수집 경로 점검”에서 네이버 응답을 확인하세요.'));
        else if (okr < 0.98) F.push(fnd('warn', '수집', m[0] + ' 분석 성공률 ' + (okr * 100).toFixed(1) + '%', meta.universe - meta.ok + '개 종목이 분석에서 빠졌습니다.', '반복되면 종목별 오류 로그(screen 워크플로)를 확인하세요.'));
        else F.push(fnd('ok', '수집', m[0] + ' 분석 성공률 ' + (okr * 100).toFixed(1) + '% (' + meta.ok + '/' + meta.universe + ')'));
        if (rows.length !== meta.ok) F.push(fnd('warn', '정합성', m[0] + ' 행 수(' + rows.length + ')와 성공 수(' + meta.ok + ')가 다름', '저장 과정에서 일부 행이 누락됐을 수 있습니다.', 'screen 워크플로를 다시 실행하세요.'));
      });
      // 3) 분포·일관성
      P('별점 분포 점검…');
      ['kr', 'us'].forEach(function (mk) {
        var rows = st[mk] || []; if (!rows.length) return;
        var D = [[0, 0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0]], low = [0, 0, 0], over = [0, 0, 0], capd = 0, lowish = [0, 0, 0];
        rows.forEach(function (r) {
          for (var h = 0; h < 3; h++) {
            var b0 = mk === 'us' ? 4 : 3, lv = r[b0 + h * 3], p = r[b0 + 1 + h * 3], t = r[b0 + 2 + h * 3];
            if (!(lv >= 1 && lv <= 5)) continue;
            D[h][lv - 1]++;
            if (!(t >= 3)) { low[h]++; continue; }
            if (SaPro) { var ex = SaPro.level(p, t); if (lv > ex) over[h]++; else if (lv < ex) { if (h === 0) capd++; else lowish[h]++; } }
          }
        });
        dist[mk] = D;
        var N = rows.length, nm = mk === 'kr' ? '국내' : '미국', hn = ['단기', '중기', '장기'];
        for (var h = 0; h < 3; h++) {
          var mx = Math.max.apply(null, D[h]), ix = D[h].indexOf(mx);
          /* 임계값 재검증은 Forward Test 20거래일이 쌓여야 근거가 생긴다 → 그 전에는 '주의'가 아니라 '참고'(수정실행이 할 수 있는 일이 없어 같은 경고가 반복되던 문제) */
          var ftS = Math.min(((st.meta && st.meta.ft && st.meta.ft.ov) || {}).settled || 0, ((st.meta && st.meta.ft && st.meta.ft.gap) || {}).settled || 99), ftN = (st.meta && st.meta.ft && st.meta.ft.need) || 20;
          if (mx / N > 0.6) F.push(ftS < ftN
            ? fnd('info', '변별력', nm + ' ' + hn[h] + ' 별점이 ★' + (ix + 1) + ' 한 곳에 ' + (mx / N * 100).toFixed(0) + '% 몰림 (FT 대기)', '분석 대상 대부분이 거래대금 50억↑ 일반 종목이라 ★1 비중이 큰 것은 자연스러운 면도 있습니다. 임계값을 바꿀 근거(Forward Test)가 아직 ' + ftS + '/' + ftN + '일입니다.', 'FT ' + ftN + '일이 쌓인 뒤 재검증합니다(지금은 수정실행 대상 아님).')
            : fnd('warn', '변별력', nm + ' ' + hn[h] + ' 별점이 ★' + (ix + 1) + ' 한 곳에 ' + (mx / N * 100).toFixed(0) + '% 몰림', '종목 간 차이를 거의 못 가려 선별 도구로서 힘이 약합니다.', 'FT ' + ftN + '일 자료로 기준 항목의 임계값을 재검증(과거 자료 재학습)하세요.'));
          if (over[h]) F.push(fnd('bad', '정합성', nm + ' ' + hn[h] + ' 별점이 항목 통과율보다 높은 종목 ' + over[h] + '개', '엔진 계산과 저장값이 어긋납니다(코드 변경 후 구버전 통계가 남았을 수 있음).', '분석통계를 다시 만들어 최신 엔진으로 덮어쓰세요.', { k: 'dispatch', wf: 'screen.yml', label: '분석통계 다시 만들기', inputs: { mode: mk } }));
          if (low[h] / N > 0.15) F.push(fnd('warn', '데이터', nm + ' ' + hn[h] + ' 평가 항목 3개 미만 종목 ' + (low[h] / N * 100).toFixed(0) + '%', '재무·수급 자료가 비어 별점이 중립으로 처리되는 종목이 많습니다.', '수집 경로(네이버 재무/수급 API) 응답을 확인하세요.'));
        }
        if (mk === 'kr' && capd) F.push(fnd('info', '공시', '국내 단기: 중대 공시로 별 상한(★2)이 걸린 종목 ' + capd + '개', '유상증자·거래정지 등 공시 키워드로 단기 점수를 제한한 정상 동작입니다.'));
        if (!F.some(function (x) { return x.area === '변별력' && x.title.indexOf(nm) === 0; })) F.push(fnd('ok', '변별력', nm + ' 별점 분포가 고르게 퍼져 있음', hn.map(function (n, i) { return n + ' ' + D[i].join('/'); }).join(' · ') + ' (★1→★5)'));
      });
    }

    // 4) Forward Test(FT) 장부
    P('Forward Test(FT) 장부 점검…');
    if (!led || !led.days) F.push(fnd('warn', '검증', 'Forward Test(FT) 장부(ledger.json)를 읽지 못함', '', 'screen 워크플로 실행 후 다시 확인하세요.'));
    else {
      var settled = led.days.filter(function (d) { return d.res && d.res.rows && d.res.rows.length; });
      ledRows = { days: led.days.length, settled: settled.length };
      if (settled.length < 5) F.push(fnd('info', '검증', 'FT 표본 부족(기본 20거래일) — 정산 ' + settled.length + '일 / 기록 ' + led.days.length + '일', '별점이 실제 다음날 시가 수익을 잘 가리는지는 최소 20거래일 이상 쌓여야 판단할 수 있습니다.', '매 영업일 자동으로 쌓입니다. 20일 후 이 점검을 다시 실행하세요.'));
      else {
        var by = { 5: [], 4: [], 3: [] }, all = [];
        settled.forEach(function (d) {
          var lvOf = {}; (d.picks || []).forEach(function (p) { lvOf[p[0]] = p[2]; });
          d.res.rows.forEach(function (r) { var lv = lvOf[r[0]]; if (lv && by[lv]) by[lv].push(r[3]); all.push(r[3]); });
        });
        var avg = function (a) { return a.length ? a.reduce(function (s, x) { return s + x; }, 0) / a.length : NaN; }, win = function (a) { return a.length ? a.filter(function (x) { return x > 0; }).length / a.length * 100 : NaN; };
        var line = [5, 4, 3].map(function (k) { return '★' + k + ' n=' + by[k].length + ' 평균 ' + (isFinite(avg(by[k])) ? avg(by[k]).toFixed(2) : '—') + '% 승률 ' + (isFinite(win(by[k])) ? win(by[k]).toFixed(0) : '—') + '%'; }).join(' · ');
        var a5 = avg(by[5]), a3 = avg(by[3]), hi = by[5].concat(by[4]), ah = avg(hi);
        if (hi.length >= 30 && ah < 0) F.push(fnd('bad', '검증', '최근 ★4 이상 선별의 다음날 시가 평균 수익이 마이너스(' + ah.toFixed(2) + '%)', line, '단기 기준 항목과 임계값을 재검증해야 합니다. 클로드에게 “분석 로직 재검증”을 요청하세요.'));
        else if (by[5].length >= 20 && by[3].length >= 20 && a5 < a3) F.push(fnd('warn', '검증', '★5 성과가 ★3보다 낮음(단계 역전)', line, '높은 별일수록 좋아야 하는데 역전됐습니다. 표본이 더 쌓인 뒤에도 지속되면 가중·기준을 재조정하세요.'));
        else F.push(fnd('ok', '검증', 'FT 통과(정산 ' + settled.length + '일)', line));
      }
    }

    // 5) 엔진 셀프테스트
    P('엔진 셀프테스트 실행…');
    if (!SaPro) F.push(fnd('bad', '엔진', '분석 엔진(research.js)을 불러오지 못함', '', '배포 상태를 확인하고 index.html과 같은 위치에 research.js가 있는지 확인하세요.'));
    else {
      tests = selfTest(SaPro);
      if (tests.bad) F.push(fnd('bad', '엔진', '분석 엔진 셀프테스트 ' + tests.bad + '/' + tests.list.length + '개 실패', tests.list.filter(function (x) { return !x.ok; }).map(function (x) { return x.name + ' → ' + x.msg; }).join(' · '), '최근 research.js 수정으로 생긴 오류일 수 있습니다. 클로드에게 실패 항목을 알려 수정을 요청하세요.'));
      else F.push(fnd('ok', '엔진', '분석 엔진 셀프테스트 ' + tests.list.length + '개 모두 통과', '경계값·결측·상승/하락/횡보·신규상장 시나리오를 합성 데이터로 확인했습니다.'));
    }

    // 6) 앱 버전 일치
    P('배포 버전 점검…');
    if (ih && vj) {
      var m = ih.match(/APP_VER\s*=\s*'([^']+)'/);
      if (m && m[1] === vj.v) F.push(fnd('ok', '배포', '앱 버전 일치 (' + vj.v + ')'));
      else F.push(fnd('warn', '배포', '앱 버전 불일치 — index.html ' + (m ? m[1] : '?') + ' / ver.json ' + vj.v, '캐시된 이전 버전이 보일 수 있습니다.', '두 값을 함께 올려 다시 배포해야 합니다(클로드에게 요청).'));
    }
    // 7) 사용자 공개 문구 점검: 종합 계산 기준 안내 존재
    if (ih) F.push(/saComposite/.test(ih) ? fnd('ok', '설계', '종합 별점이 단기·중기·장기 가중평균 방식으로 계산됨') : fnd('warn', '설계', '종합 별점 계산이 기간별 점수와 분리되어 있을 수 있음', '', '종합 = 기간별 가중평균 방식으로 통일하는 것이 좋습니다.'));

    var ideas = [];
    if (!ledRows || ledRows.settled < 20) ideas.push({ t: 'Forward Test(FT) 기본 표본량 20거래일 누적', d: '매 영업일 자동 기록 중입니다. 20일이 쌓이면 ★별 단계의 실제 다음날 시가 수익으로 기준 항목·종합 가중치(25/35/40)를 근거 있게 재조정할 수 있습니다.' });
    ideas.push({ t: '미국 종목 기준 재검증', d: '국내는 과거 자료로 항목 기준을 검증했지만 미국 종목은 같은 방식의 검증이 아직 없습니다. 미국 일봉 이력 데이터셋을 만들어 임계값을 재학습하는 작업을 권장합니다.' });
    ideas.push({ t: '15:10 스냅샷과 실제 종가 차이 보정', d: '15:10 기준 자료는 종가와 중앙값 0.36%(상위10% 1.05%) 차이가 있습니다. 장 마감 후 16:00 확정 종가로 한 번 더 재게시하면 복기·장부 정확도가 올라갑니다.' });
    ideas.push({ t: '주도주 표시 안정성 개선', d: '주도주 태그는 날짜별 변동이 커서 신뢰도가 낮습니다. 3일 연속 유지 같은 조건을 더하면 노이즈를 줄일 수 있습니다.' });
    var order = { bad: 0, warn: 1, info: 2, ok: 3 }; F.sort(function (a, b) { return order[a.sev] - order[b.sev]; });
    return { at: Date.now(), kind: 'analysis', ideas: ideas, findings: F, score: score(F), sum: summarize(F), tests: tests, dist: dist, ledger: ledRows };
  }

  /* ---------- 운영점검 ---------- */
  var WF = [
    { f: 'quotes.yml', n: '시세 수집', exp: '5분마다(실제는 GitHub 지연으로 불규칙)', maxMin: 40, win: 'market' },
    { f: 'stocks.yml', n: '종목 목록', exp: '평일 15:00 · 미국 마감 20분 전', maxMin: 26 * 60, win: 'wd', slot: [15, 0] },
    { f: 'screen.yml', n: '분석통계', exp: '평일 15:10 · 미국 마감 10분 전', maxMin: 26 * 60, win: 'wd', slot: [15, 10] },
    { f: 'night.yml', n: '야간선물', exp: '야간 시간대 15~30분 간격', maxMin: 60 * 14, win: 'day' },
    { f: 'ppi.yml', n: '생산자물가(PPI)', exp: '매일 09:20', maxMin: 30 * 60, win: 'any' },
    { f: 'watchdog.yml', n: '자동 감시', exp: '10분마다(장 시간대 중요)', maxMin: 40, win: 'market' }
  ];
  var AUTO_RERUN = { 'quotes.yml': 1, 'stocks.yml': 1, 'screen.yml': 1 };   // scripts/watchdog.py 가 다시 실행해 주는 작업
  /* 주말·월요일 새벽은 평일 예약이 돌지 않는 구간 */
  /* 평일 정시 예약: 지금 기준 '이미 지났어야 할(+90분 여유)' 가장 최근 평일 예약 시각(실제 UTC ms). 월요일 오전엔 지난 금요일 슬롯이 기준이 됨 */
  function lastSlot(kn, hh, mm) {
    var d = new Date(Date.UTC(kn.getUTCFullYear(), kn.getUTCMonth(), kn.getUTCDate(), hh, mm, 0));
    for (var i = 0; i < 10; i++) { var wd = d.getUTCDay(); if (wd >= 1 && wd <= 5 && d.getTime() + 90 * 60000 <= kn.getTime()) break; d = new Date(d.getTime() - 86400000); }
    return d.getTime() - 9 * 3600000;
  }
  function offDay(n) { var d = n.getUTCDay(), hm = n.getUTCHours() * 100 + n.getUTCMinutes(); return d === 0 || d === 6 || (d === 1 && hm < 930); }
  /* 지금까지 수집이 끝났어야 하는 가장 최근 야간선물 세션 종료일(화~토). 수집 시간(06:00~10:30)이 지난 날만 센다. n 은 kstNow() */
  function nightDue(n) { var d = new Date(n.getTime() - 630 * 60000); while (d.getUTCDay() < 2) d = new Date(d.getTime() - 864e5); return ymd(d); }
  function nightHave(j, n) { return !!(j && (j.pct || j.close) && String(j.closed || '') >= nightDue(n)); }
  function inMarketWindow(n) { var d = n.getUTCDay(), hm = n.getUTCHours() * 100 + n.getUTCMinutes(); return (d >= 1 && d <= 5 && hm >= 650) || (d >= 2 && d <= 6 && hm < 650); }
  /* 두 시각(ms) 사이에서 장 시간대에 속한 분 — 장이 닫힌 주말 간격을 '불규칙'으로 세지 않기 위함 */
  function marketMin(from, to) { var m = 0; for (var t = from; t < to; t += 60000) if (inMarketWindow(new Date(t + 9 * 3600e3))) m += Math.min(60000, to - t) / 60000; return m; }

  async function auditOps(ctx) {
    ctx = ctx || {}; var F = [], P = function (m) { if (ctx.progress) ctx.progress(m); }, wfRows = [], probes = [], files = [], now = Date.now(), kn = kstNow();
    P('예약 실행 기록 읽는 중…');
    var nightJ = await own('night.json').then(function (r) { return r.j; }, function () { return null; });
    var runs = await Promise.allSettled(WF.map(function (w) { return J(API + 'actions/workflows/' + w.f + '/runs?per_page=30', 15000, { headers: HDR }); }));
    var limited = runs.some(function (r) { return r.status === 'rejected' && (r.reason.status === 403 || r.reason.status === 429); });
    if (limited) F.push(fnd('warn', '예약', 'GitHub 조회 한도 초과(익명 시간당 60회)', '잠시 후 다시 점검하거나 아래에서 GitHub 토큰을 연결하면 한도가 늘어납니다.', '토큰 연결(선택) 후 재점검'));
    WF.forEach(function (w, i) {
      var r = runs[i];
      if (r.status !== 'fulfilled') { wfRows.push({ w: w, err: r.reason && r.reason.message || '실패' }); if (!limited) F.push(fnd('warn', '예약', w.n + ': 실행 기록을 읽지 못함', (r.reason && r.reason.message) || '', 'GitHub 연결 상태를 확인하고 다시 점검하세요.')); return; }
      var rs = (r.value.j && r.value.j.workflow_runs) || [], last = rs[0], done = rs.filter(function (x) { return x.status === 'completed'; });
      var fails = done.filter(function (x) { return x.conclusion === 'failure' || x.conclusion === 'timed_out'; }).length;
      var times = rs.map(function (x) { return Date.parse(x.created_at); }).sort(function (a, b) { return b - a; }), gaps = [];
      for (var k = 0; k < times.length - 1; k++) {
        if (w.f !== 'quotes.yml') gaps.push((times[k] - times[k + 1]) / 60000);
        else { var g = marketMin(times[k + 1], times[k]); if (g > 0) gaps.push(g); }   // 시세는 장 시간대 간격만
      }
      gaps.sort(function (a, b) { return a - b; });
      var med = gaps.length ? gaps[Math.floor(gaps.length / 2)] : NaN, p90 = gaps.length ? gaps[Math.floor(gaps.length * 0.9)] : NaN;
      var cons = []; for (var q = 0; q < done.length; q++) { if (done[q].conclusion === 'failure' || done[q].conclusion === 'timed_out') cons.push(1); else break; }
      var okRun = done.filter(function (x) { return x.conclusion === 'success'; })[0];
      var row = { w: w, okAt: okRun ? Date.parse(okRun.created_at) : NaN, last: last ? Date.parse(last.created_at) : NaN, status: last ? (last.status === 'completed' ? last.conclusion : last.status) : '—', total: rs.length, fails: fails, streak: cons.length, med: med, p90: p90, url: last && last.html_url };
      wfRows.push(row);
      if (!last) { F.push(fnd('warn', '예약', w.n + ': 실행 기록 없음', w.exp, '워크플로가 비활성화됐는지 확인하세요.', { k: 'dispatch', wf: w.f, label: w.n + ' 지금 실행' })); return; }
      var age = (now - row.last) / 60000, stale = false;
      if (w.win === 'market') stale = inMarketWindow(kn) && age > w.maxMin;
      else if (w.win === 'wd') { var sl = lastSlot(kn, w.slot[0], w.slot[1]); stale = row.last < sl - 10 * 60000; }
      else if (w.win === 'day') stale = age > w.maxMin + (offDay(kn) ? 60 * 60 : 0);
      else stale = age > w.maxMin;
      if (row.streak >= 2) F.push(fnd('bad', '예약', w.n + ': 연속 실패 ' + row.streak + '회', '최근 실행 ' + fmtAge(now - row.last) + ' · ' + w.exp, '실행 로그에서 오류 원인을 확인하고 재실행하세요.', { k: 'dispatch', wf: w.f, label: w.n + ' 다시 실행', url: row.url }));
      else if (row.streak === 1) F.push(fnd('warn', '예약', w.n + ': 최근 1회 실패', '일시적 오류일 수 있습니다. ' + w.exp, '다음 실행에서 회복되는지 확인하세요.', { k: 'dispatch', wf: w.f, label: w.n + ' 다시 실행', url: row.url }));
      else if (stale && w.f === 'watchdog.yml' && wfRows.some(function (q) { return q.w.f === 'quotes.yml' && (now - q.okAt) / 60000 <= w.maxMin; })) F.push(fnd('ok', '예약', w.n + ': 정상 (시세 수집 실행 끝에서 감시 중)', '단독 예약은 ' + fmtAge(now - row.last) + ' 실행 — 시세 수집이 도는 동안에는 매 회차 끝에 같은 감시가 실행됩니다.'));
      else if (stale && w.f === 'night.yml' && nightHave(nightJ, kn)) F.push(fnd('ok', '예약', w.n + ': 정상 (' + nightJ.closed + ' 마감값 확보)', '단독 예약은 ' + fmtAge(now - row.last) + ' 실행 — 새로 받을 마감값이 없으며, 아침에는 시세 수집도 함께 받아옵니다.'));
      else if (stale) F.push(fnd(w.win === 'market' ? 'bad' : 'warn', '예약', w.n + ': 마지막 실행 ' + fmtAge(now - row.last), w.exp + ' — 예상보다 오래 멈춰 있습니다.', AUTO_RERUN[w.f] ? '자동 감시(watchdog)가 조건에 따라 재실행하지만, 급하면 지금 실행하세요.' : '이 작업은 자동 감시의 재실행 대상이 아닙니다. 지금 실행하세요.', { k: 'dispatch', wf: w.f, label: w.n + ' 지금 실행' }));
      else F.push(fnd('ok', '예약', w.n + ': 정상 (최근 ' + fmtAge(now - row.last) + ')', w.exp + ' · 최근 ' + done.length + '회 중 실패 ' + fails));
      if (w.f === 'quotes.yml' && isFinite(p90) && p90 > 30) F.push(fnd('warn', '예약', '시세 예약 실행이 불규칙함 — 장중 중간 간격 ' + Math.round(med) + '분 · 상위10% ' + Math.round(p90) + '분', 'GitHub는 부하가 큰 시간대 예약(cron) 실행을 건너뛰거나 늦춥니다(5분 설정이어도 실제는 수십 분~수 시간). 현재는 watchdog이 15분 정체 시 대신 실행해 보완합니다.', '대안: ① 장중에는 수집 루프가 한 번 실행에 약 4.5분을 이어 도는 현재 구조 유지 ② 더 촘촘히 필요하면 Cloudflare Worker의 Cron Trigger(무료)로 워크플로를 깨우는 방식 도입 — 필요하면 클로드에게 요청하세요.'));
    });

    P('데이터 신선도 점검…');
    var FR = await Promise.allSettled([dataFile('quotes.json'), dataFile('rt.json'), own('stocks.json'), own('stocks_us.json'), own('stats.json'), own('night.json'), own('ppi.json'), own('close.json'), own('brief.json'), own('live.json'), own('econ.json')]);
    function fval(i) { return FR[i].status === 'fulfilled' ? FR[i].value.j : null; }
    function chk(name, i, getT, maxMin, note, wf) {
      var j = fval(i); if (!j) { files.push({ n: name, err: true }); F.push(fnd('bad', '자료', name + ': 읽기 실패', '', '배포·워크플로 상태를 확인하세요.', wf ? { k: 'dispatch', wf: wf, label: '관련 수집 다시 실행' } : null)); return; }
      var t = getT(j), age = isFinite(t) ? (now - t) / 60000 : NaN;
      files.push({ n: name, t: t, age: age, max: maxMin });
      if (!isFinite(age)) F.push(fnd('info', '자료', name + ': 갱신 시각 정보 없음'));
      else if (maxMin && age > maxMin) F.push(fnd(note && note.soft ? 'info' : 'warn', '자료', name + ': ' + fmtAge(now - t) + ' 갱신', (note && note.t) || '', '', wf ? { k: 'dispatch', wf: wf, label: '관련 수집 다시 실행' } : null));
      else F.push(fnd('ok', '자료', name + ': ' + fmtAge(now - t) + ' 갱신'));
    }
    var mk = inMarketWindow(kn);
    chk('시세(quotes)', 0, function (j) { return Date.parse(j.updated); }, mk ? 25 : 60 * 60, { t: mk ? '장 시간대인데 15분 넘게 정체' : '장이 닫혀 있으면 정상' , soft: !mk }, 'quotes.yml');
    chk('실시간 보조(rt)', 1, function (j) { return Date.parse(j.t); }, mk ? 30 : 60 * 60, { soft: !mk }, 'quotes.yml');
    chk('국내 종목 목록', 2, function (j) { return Date.parse(j.updated); }, 60 * 30, { t: '평일 15:00 갱신 — 주말·휴장 직후엔 정상', soft: true }, 'stocks.yml');
    chk('미국 종목 목록', 3, function (j) { return Date.parse(j.updated); }, 60 * 30, { t: '미국 마감 20분 전 갱신 — 휴장 직후엔 정상', soft: true }, 'stocks.yml');
    chk('분석통계', 4, function (j) { return Date.parse(j.updated); }, 60 * 30, { t: '평일 15:10 갱신 — 주말·휴장 직후엔 정상', soft: true }, 'screen.yml');
    chk('경제지표(PPI)', 6, function (j) { return Date.parse(j.updated); }, 60 * 36, null, 'ppi.yml');
    chk('경제지표(CPI·고용)', 10, function (j) { return Date.parse(j.updated); }, 60 * 36, null, 'ppi.yml');
    // 브리핑 날짜
    var br = fval(8), cl = fval(7);
    if (br) { var bd = String(br.date || '').slice(0, 10), ek = expectedKrAsof(); files.push({ n: '아침 브리핑', txt: br.date + ' · ' + br.asof }); F.push(bd >= ek.slice(0, 10) || kn.getUTCDay() === 0 || kn.getUTCDay() === 6 || kn.getUTCDay() === 1 ? fnd('ok', '자료', '아침 브리핑: ' + br.date) : fnd('info', '자료', '아침 브리핑 날짜가 ' + bd, '평일 아침 7시 이후에 새로 게시됩니다(스케줄 작업).')); }
    if (cl) files.push({ n: '마감 브리핑', txt: cl.date + ' · ' + cl.asof });
    /* 마감 브리핑은 '평일 오후 4시 이전 게시'가 약속 — 4시가 지났는데 오늘 자료가 없으면 문제, 4시 넘겨 게시됐으면 주의 */
    (function () {
      var wd = kn.getUTCDay(), hm = kn.getUTCHours() * 100 + kn.getUTCMinutes(), today = ymd(kn);
      if (wd < 1 || wd > 5 || hm < 1600) return;
      var cd = cl ? String(cl.date || '').slice(0, 10) : '', ca = cl ? String(cl.asof || '').slice(0, 5) : '';
      if (cd !== today) F.push(fnd(hm >= 1605 ? 'bad' : 'warn', '자료', '마감 브리핑: 오늘(' + today + ') 자료가 아직 없음 — 오후 4시 게시 약속 지연', '마감 브리핑 작성 작업이 늦거나 실패했을 수 있습니다(휴장일이면 무시).', '관리 센터에서 \'수정실행 요청\' 또는 작업 로그를 확인하세요.'));
      else if (ca > '16:00') F.push(fnd('warn', '자료', '마감 브리핑: ' + ca + ' 게시 — 4시 이후 게시됨', '오늘은 약속 시각(16:00)을 넘겨 게시됐습니다. 작성 시작 시각·소요시간을 점검하세요.'));
      else F.push(fnd('ok', '자료', '마감 브리핑: ' + ca + ' 게시 (4시 이전)'));
    })();

    P('수집 경로 점검…');
    var W = (ctx.worker || '').replace(/\/+$/, '');
    if (ctx.noProbe) { }
    else if (!W) F.push(fnd('warn', '경로', '서버 주소가 없어 네이버 수집 경로를 점검하지 못함', '', '로그인 화면의 서버 주소를 입력하세요.'));
    else {
      var PR = [
        ['시세·기본(삼성전자)', 'https://m.stock.naver.com/api/stock/005930/basic', function (j) { return j && j.closePrice; }],
        ['투자지표·수급', 'https://m.stock.naver.com/api/stock/005930/integration', function (j) { return j && j.totalInfos && j.dealTrendInfos; }],
        ['가격 이력(일봉)', 'https://m.stock.naver.com/api/stock/005930/price?pageSize=5&page=1', function (j) { return Array.isArray(j) && j.length && j[0].closePrice; }],
        ['재무(연간)', 'https://m.stock.naver.com/api/stock/005930/finance/annual', function (j) { return j && (j.financeInfo || j.rowList); }],
        ['공시', 'https://m.stock.naver.com/api/stock/005930/disclosure?pageSize=3', function (j) { return Array.isArray(j) || (j && typeof j === 'object' && Object.keys(j).length > 0); }],
        ['미국 종목(엔비디아)', 'https://api.stock.naver.com/stock/NVDA.O/basic', function (j) { return j && j.closePrice; }],
        ['미국 지수(SOX)', 'https://api.stock.naver.com/index/.SOX/price?pageSize=3&page=1', function (j) { return Array.isArray(j) && j.length; }],
        ['실시간 배치(polling)', 'https://polling.finance.naver.com/api/realtime?query=SERVICE_ITEM:005930', function (j) { return j && typeof j === 'object' && Object.keys(j).length > 0; }],
        ['종목 검색(ac)', 'https://ac.stock.naver.com/ac?q=%EC%82%BC%EC%84%B1&target=stock', function (j) { return j && typeof j === 'object' && Object.keys(j).length > 0; }]
      ];
      var n401 = 0;
      var PRR = await Promise.allSettled(PR.map(function (p) { return J(W + '/?u=' + encodeURIComponent(p[1]), 15000, ctx.pw ? { headers: { 'X-Admin': ctx.pw } } : null); }));
      PR.forEach(function (p, i) {
        var r = PRR[i], row = { n: p[0] };
        if (r.status === 'fulfilled') { var okShape = false; try { okShape = !!p[2](r.value.j); } catch (e) { } row.ms = r.value.ms; row.ok = okShape; row.st = okShape ? '정상' : '응답 형식 변경 의심'; }
        else { row.ok = false; row.st = (r.reason && r.reason.status ? 'HTTP ' + r.reason.status : '연결 실패'); row.err = true; }
        probes.push(row);
        if (row.ok) F.push(row.ms > 5000 ? fnd('warn', '경로', p[0] + ': 응답 느림 ' + (row.ms / 1000).toFixed(1) + '초', '', '지속되면 캐시 시간을 늘리거나 호출 수를 줄이세요.') : fnd('ok', '경로', p[0] + ': 정상 (' + row.ms + 'ms)'));
        else if (/HTTP 401/.test(row.st)) n401++;
        else F.push(fnd(row.st === '응답 형식 변경 의심' ? 'warn' : 'bad', '경로', p[0] + ': ' + row.st, row.st === '응답 형식 변경 의심' ? '네이버가 응답 구조를 바꿨을 수 있습니다.' : '네이버 차단·서버 오류·Worker 장애 가능성이 있습니다.', row.st === '응답 형식 변경 의심' ? '클로드에게 이 항목을 알려 파서 수정을 요청하세요(앱·분석 엔진 영향).' : 'Cloudflare Worker 상태와 네이버 접속 가능 여부를 확인하세요.'));
      });
      if (n401) F.push(fnd('warn', '경로', '승인 모드 때문에 네이버 수집 경로 ' + n401 + '곳을 점검하지 못함 (401)', '관리자 암호로도 인증되지 않았습니다. 서버(Worker) 코드가 옛 버전이거나 관리자 암호가 다릅니다.', 'worker/naver-proxy.js 최신본을 Cloudflare Worker에 배포한 뒤 다시 점검하세요. (최신본은 관리자 암호로 프록시 점검을 허용합니다.)'));
    }

    P('배포 점검…');
    var DR = await Promise.allSettled([own('ver.json'), J(API + 'actions/runs?per_page=30', 15000, { headers: HDR }), J(API + 'contents/ver.json?ref=main', 15000, { headers: HDR })]);
    var dv = DR[0].status === 'fulfilled' ? DR[0].value.j : null, pr = DR[1].status === 'fulfilled' ? (DR[1].value.j.workflow_runs || []).filter(function (x) { return /pages build/i.test(x.name || ''); }) : null, cv = null;
    if (DR[2].status === 'fulfilled' && DR[2].value.j && DR[2].value.j.content) { try { cv = JSON.parse(atob(DR[2].value.j.content.replace(/\n/g, ''))); } catch (e) { } }
    if (dv && cv) F.push(dv.v === cv.v ? fnd('ok', '배포', '배포 반영 완료 (' + dv.v + ')') : fnd('info', '배포', '새 버전 배포 대기 중 — 저장소 ' + cv.v + ' / 사이트 ' + dv.v, '보통 5~10분 안에 반영됩니다.'));
    if (pr && pr[0]) { var lp = pr[0], bad = lp.conclusion === 'failure'; F.push(bad ? fnd('bad', '배포', 'GitHub Pages 최근 배포 실패', fmtAge(now - Date.parse(lp.created_at)), '배포 로그를 확인하세요.', { k: 'link', url: lp.html_url, label: '배포 로그 열기' }) : fnd('ok', '배포', 'GitHub Pages 최근 배포 ' + (lp.status === 'completed' ? '성공' : '진행 중') + ' (' + fmtAge(now - Date.parse(lp.created_at)) + ')')); }

    var ideas = [];
    ideas.push({ t: '시세 수집 예약을 Cloudflare Cron으로 보강', d: 'GitHub 예약(cron)은 부하 시 수십 분~수 시간 늦어집니다. Worker의 Cron Trigger(무료)가 5분마다 워크플로를 깨우면 장중 시세 공백을 거의 없앨 수 있습니다. (Worker 재배포 필요)' });
    ideas.push({ t: '네이버 장애 대비 보조 출처', d: '네이버가 응답 형식을 바꾸거나 막으면 분석·시세가 함께 멈춥니다. 핵심 지표(지수·환율·유가)는 보조 출처를 두고, 종목 자료는 실패 시 마지막 정상값 표시를 유지하는 현재 방식을 확장할 수 있습니다.' });
    ideas.push({ t: '이상 발생 시 푸시 알림', d: '문제(연속 실패·장중 시세 정체)가 생기면 폰으로 알림을 보내면 관리자 화면을 열지 않아도 알 수 있습니다. 요청하시면 알림 채널을 연결해 드립니다.' });
    var order = { bad: 0, warn: 1, info: 2, ok: 3 }; F.sort(function (a, b) { return order[a.sev] - order[b.sev]; });
    return { at: Date.now(), kind: 'ops', ideas: ideas, findings: F, score: score(F), sum: summarize(F), wf: wfRows, probes: probes, files: files };
  }

  /* ---------- 예약 점검: 약속한 게시 시각 vs 실제 게시 시각 (항목별) ---------- */
  async function auditSched(ctx) {
    ctx = ctx || {}; var P = ctx.progress || function () { };
    P('게시 상태 읽는 중…');
    var now = Date.now(), kn = kstNow(), wd = kn.getUTCDay(), today = ymd(kn), isWd = wd >= 1 && wd <= 5;
    function at(hm, dayStr) { var p = hm.split(':'); var d = (dayStr || today).split('-'); return Date.UTC(+d[0], +d[1] - 1, +d[2], +p[0], +p[1]) - 9 * 3600e3; }   // KST 시각 → epoch
    function ts(s) { var t = Date.parse(s); return isFinite(t) ? t : null; }
    function hm(t) { if (!t) return '—'; var d = new Date(t + 9 * 3600e3); return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()); }
    function hmd(t) { if (!t) return '—'; var d = new Date(t + 9 * 3600e3), same = ymd(d) === today; return (same ? '' : pad(d.getUTCMonth() + 1) + '/' + pad(d.getUTCDate()) + ' ') + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()); }
    var R = await Promise.allSettled([dataFile('quotes.json'), own('stocks.json'), own('stats.json'), own('stocks_us.json'), own('brief.json'), own('close.json'), own('live.json'), own('night.json'), own('ppi.json'), own('ledger.json')]);
    function g(i) { return R[i].status === 'fulfilled' ? R[i].value.j : null; }
    var Q = g(0), ST = g(1), SS = g(2), SU = g(3), BR = g(4), CL = g(5), LV = g(6), NG = g(7), PP = g(8), LG = g(9);
    var rows = [];
    function add(r) { rows.push(r); }
    /* 판정: 예정(E)·허용(G분)·실제(A). 평일이 아니거나 예정 전이면 '대기' */
    function judge(o) {
      var E = o.E, A = o.A, G = (o.G || 5) * 60000, st, note = '';
      if (o.err) return { st: 'bad', txt: '읽기 실패', note: o.err };
      if (!o.run) return { st: 'idle', txt: o.idle || '해당 없음', note: A ? '마지막 게시 ' + hmd(A) : '' };
      if (now < E) return { st: 'wait', txt: '⏳ ' + hm(E) + ' 예정', note: A ? '직전 게시 ' + hmd(A) : '' };
      if (A != null && A >= E - 60000) {
        var d = Math.round((A - E) / 60000);
        if (A - E > 3 * 3600e3) return { st: 'ok', txt: '정상', note: '이후 다시 갱신됨 ' + hmd(A) };
        if (A - E <= G) return { st: 'ok', txt: '정상', note: '게시 ' + hmd(A) + ' · 예정 대비 +' + Math.max(d, 0) + '분' };
        /* 늦게라도 이미 게시됨 → 지금 할 일은 없으므로 '대기'(다음 예정 기다림)로 두고, 지연은 횟수로만 센다(12/09) */
        return { st: 'wait', posted: 1, late: d, txt: '지난 게시 +' + d + '분 지연 · 게시됨', note: '게시 ' + hmd(A) + ' · 예정 ' + hm(E) };
      }
      var late = Math.round((now - E) / 60000);
      return { st: now - E > G * 3 ? 'bad' : 'warn', txt: '미게시', note: '예정 ' + hm(E) + ' 후 ' + late + '분 경과 · 마지막 게시 ' + hmd(A) };
    }
    function push(name, rule, o) { var j = judge(o); add({ n: name, rule: rule, st: j.st, txt: j.txt, note: j.note, posted: j.posted || 0, late: j.late || 0, wf: j.posted ? null : (o.wf || null) }); }

    /* 1) 시세 수집 — 장중 10분 이상 정체 */
    var qa = Q && ts(Q.updated), mk = isWd && now >= at('09:00') && now <= at('15:40');
    if (!Q) push('시세 수집(5분 주기)', '장중 10분 이내 갱신', { err: R[0].reason && R[0].reason.message || '자료 없음' });
    else if (!mk) add({ n: '시세 수집(5분 주기)', rule: '장중 10분 이내 갱신', st: 'idle', txt: '장 마감/휴장', note: '마지막 ' + hmd(qa) });
    else { var age = (now - qa) / 60000; add({ n: '시세 수집(5분 주기)', rule: '장중 10분 이내 갱신', st: age <= 10 ? 'ok' : age <= 20 ? 'warn' : 'bad', txt: age <= 10 ? '정상' : '정체', note: '마지막 ' + hmd(qa) + ' (' + Math.round(age) + '분 전)', wf: age > 10 ? { wf: 'quotes.yml', label: '시세 수집 다시 실행' } : null }); }
    /* 포착 엔진(CHASER) — 시세 파일 안의 surge 시각 */
    if (Q) { var sg = Q.surge || {}, sa = sg.date === today && sg.t ? at(sg.t) : null; if (!mk) add({ n: 'CHASER 포착 엔진', rule: '장중 10분 이내 갱신', st: 'idle', txt: '장 마감/휴장', note: sa ? '마지막 ' + hm(sa) : '' }); else { var ag2 = sa ? (now - sa) / 60000 : 1e9; add({ n: 'CHASER 포착 엔진', rule: '장중 10분 이내 갱신', st: ag2 <= 10 ? 'ok' : ag2 <= 20 ? 'warn' : 'bad', txt: ag2 <= 10 ? '정상' : '정체', note: sa ? '마지막 ' + hm(sa) + ' (' + Math.round(ag2) + '분 전)' : '오늘 기록 없음' }); } }

    /* 2~3) 국내 종목 목록·분석통계 */
    /* 종목 목록 파일은 미국 목록 실행 때도 다시 저장돼 시각이 덮이므로, 15:00 이후 갱신됐는지만 본다 */
    var stA = ST && ts(ST.updated);
    if (isWd && now >= at('15:00') && stA && stA >= at('15:00')) add({ n: '국내 종목 목록', rule: '평일 15:00', st: 'ok', txt: '정상', note: '15:00 이후 갱신됨 (마지막 저장 ' + hmd(stA) + ')' });
    else push('국내 종목 목록', '평일 15:00', { run: isWd, E: at('15:00'), G: 8, A: stA, err: !ST && '읽기 실패', wf: { wf: 'stocks.yml', label: '종목 목록 다시 실행' } });
    push('국내 분석통계', '평일 15:10', { run: isWd, E: at('15:10'), G: 8, A: SS && SS.meta && SS.meta.kr && ts(SS.meta.kr.at), err: !SS && '읽기 실패', wf: { wf: 'screen.yml', label: '분석통계 다시 실행', inputs: { mode: 'kr' } } });
    /* 4) 미국 목록·통계: 직전 미국 마감 기준 */
    var ue = etParts(), ud = new Date(Date.UTC(ue.y, ue.m - 1, ue.d)), usClose = null;
    for (var b = 0; b < 6 && !usClose; b++) {
      var dd = new Date(ud.getTime() - b * 864e5), w = dd.getUTCDay(); if (w === 0 || w === 6) continue;
      var off = (function () { var t = Date.UTC(dd.getUTCFullYear(), dd.getUTCMonth(), dd.getUTCDate(), 21, 0); var f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hour12: false }).format(new Date(t)); return (+f % 24) === 16 ? 21 : 20; })();   // EST=21시 UTC, EDT=20시 UTC
      var closeMs = Date.UTC(dd.getUTCFullYear(), dd.getUTCMonth(), dd.getUTCDate(), off, 0);
      if (closeMs - 20 * 60000 <= now) usClose = closeMs;
    }
    if (usClose) {
      push('미국 종목 목록', '미국 마감 20분 전(' + hm(usClose - 20 * 60000) + ')', { run: true, E: usClose - 20 * 60000, G: 8, A: SU && ts(SU.updated), err: !SU && '읽기 실패', wf: { wf: 'stocks.yml', label: '종목 목록 다시 실행' } });
      push('미국 분석통계', '미국 마감 10분 전(' + hm(usClose - 10 * 60000) + ')', { run: true, E: usClose - 10 * 60000, G: 8, A: SS && SS.meta && SS.meta.us && ts(SS.meta.us.at), err: !SS && '읽기 실패', wf: { wf: 'screen.yml', label: '분석통계 다시 실행', inputs: { mode: 'us' } } });
    }
    /* 5) 아침 브리핑 06:03 (약속: 07:00 이전) */
    var bd = BR && String(BR.date || '').slice(0, 10), bm = BR && /(\d{1,2}):(\d{2})/.exec(BR.asof || ''), bA = bd && bm ? at(pad(+bm[1]) + ':' + bm[2], bd) : null;
    push('아침 브리핑', '평일 06:03 시작 · 07:00 이전', { run: isWd && now >= at('06:03'), E: at('06:03'), G: 57, A: bA, err: !BR && '읽기 실패', idle: '평일 아님/예정 전' });
    /* 6) 마감 브리핑 15:38 (약속: 16:00 이전) */
    var cd = CL && String(CL.date || '').slice(0, 10), cA = cd && CL.asof ? at(String(CL.asof).slice(0, 5), cd) : null;
    push('마감 브리핑', '평일 15:38 시작 · 16:00 이전', { run: isWd, E: at('15:38'), G: 22, A: cA, err: !CL && '읽기 실패' });
    /* 7) 장중 시황 뉴스 줄: 매시 26분(09~15시) */
    var lines = (LV && LV.date === today && Array.isArray(LV.lines)) ? LV.lines : [], lA = null;
    lines.forEach(function (x) { var t = /^(\d{2}):(\d{2})$/.test(x.a || '') ? at(x.a) : null; if (t && (!lA || t > lA)) lA = t; });
    var slot = null; if (isWd) for (var h = 15; h >= 9; h--) { var e = at(pad(h) + ':26'); if (e <= now) { slot = e; break; } }
    push('장중 시황 뉴스 줄', '평일 09~15시 매시 26분', { run: isWd && slot && now <= at('16:30'), E: slot || 0, G: 20, A: lA, err: !LV && '읽기 실패', idle: '장 마감/휴장' });
    /* 8) 야간선물 마감값 */
    var nE = null; for (var k = 0; k < 6 && !nE; k++) { var dn = new Date(kn.getTime() - k * 864e5), wn = dn.getUTCDay(); if (wn >= 2 && wn <= 6) { var t6 = at('06:20', ymd(dn)); if (t6 <= now) nE = ymd(dn); } }
    add({ n: '야간선물 마감값', rule: '화~토 06:00 마감 → 당일 반영', st: !NG ? 'bad' : NG.closed >= nE ? 'ok' : 'warn', txt: !NG ? '읽기 실패' : NG.closed >= nE ? '정상' : '지연', note: NG ? '최근 마감 ' + NG.closed + ' ' + (NG.at || '') + ' · 기준 ' + nE : '' });
    /* 9) 분석 장부(종가배팅 기록) */
    var lgLast = LG && LG.days && LG.days.length ? LG.days[LG.days.length - 1].d : null, expD = expectedKrAsof();
    add({ n: '분석 장부(종가배팅 기록)', rule: '평일 15:10 후 오늘 기록 추가', st: !LG ? 'bad' : lgLast >= expD ? 'ok' : 'warn', txt: !LG ? '읽기 실패' : lgLast >= expD ? '정상' : '미반영', note: lgLast ? '마지막 기록일 ' + lgLast + ' · 기준 ' + expD : '' });
    /* 10) 경제지표(PPI) */
    var pA = PP && ts(PP.updated); add({ n: '경제지표(PPI·CPI)', rule: '매일 09:20 확인', st: !PP ? 'bad' : (now - pA) <= 36 * 3600e3 ? 'ok' : 'warn', txt: !PP ? '읽기 실패' : (now - pA) <= 36 * 3600e3 ? '정상' : '오래됨', note: pA ? '마지막 확인 ' + hmd(pA) : '' });

    /* 지연 횟수: 늦게 게시된 날을 항목별로 기록(이 기기, 최근 14일 보관) → 최근 7일 3회 이상이면 '주의'로 올려 수정 여부를 판단하게 함 */
    var LH = {}, hasLS = typeof localStorage !== 'undefined';
    try { if (hasLS) LH = JSON.parse(localStorage.getItem('ad_sch_late') || '{}') || {}; } catch (e) { LH = {}; }
    var d14 = ymd(new Date(kn.getTime() - 14 * 864e5)), d7 = ymd(new Date(kn.getTime() - 6 * 864e5));
    rows.forEach(function (r) {
      var a = (LH[r.n] || []).filter(function (x) { return x.d >= d14; });
      if (r.late) { a = a.filter(function (x) { return x.d !== today; }); a.push({ d: today, m: r.late }); }
      LH[r.n] = a;
      var w = a.filter(function (x) { return x.d >= d7; }); r.lateN = w.length;
      if (!w.length || r.st === 'bad') return;
      var mx = Math.max.apply(null, w.map(function (x) { return x.m; }));
      if (w.length >= 3 && r.st !== 'warn') { r.st = 'warn'; r.rep = 1; r.txt = '최근 7일 지연 ' + w.length + '회(최대 +' + mx + '분)'; r.note = (r.note ? r.note + ' · ' : '') + '지연일 ' + w.map(function (x) { return x.d.slice(5) + '(+' + x.m + '분)'; }).join(', '); }
      else if (r.st === 'wait' || r.st === 'ok') r.note = (r.note ? r.note + ' · ' : '') + '최근 7일 지연 ' + w.length + '회';
    });
    try { if (hasLS) localStorage.setItem('ad_sch_late', JSON.stringify(LH)); } catch (e) { }
    var c = { ok: 0, warn: 0, bad: 0, idle: 0, wait: 0 }; rows.forEach(function (r) { c[r.st] = (c[r.st] || 0) + 1; });
    /* 관리자 할 일: 담당(자동 수집=GitHub, 글 작성=클로드 예약 작업)과 자동 복구 여부에 따라 안내 */
    var OWN = {
      '시세 수집(5분 주기)': ['gh', '감시 기능이 15분 넘게 멈추면 자동으로 다시 실행해요.'],
      'CHASER 포착 엔진': ['gh', '시세 수집과 함께 돌아요. 시세 수집이 정상이 되면 함께 풀려요.'],
      '국내 종목 목록': ['gh', '감시 기능이 1분 안에 자동으로 다시 실행해요.'],
      '국내 분석통계': ['gh', '감시 기능이 15:08:30에 미리 실행하고, 빠지면 1분 안에 다시 실행해요.'],
      '미국 종목 목록': ['gh', '감시 기능이 자동으로 다시 실행해요.'],
      '미국 분석통계': ['gh', '감시 기능이 자동으로 다시 실행해요.'],
      '아침 브리핑': ['cl', '클로드 예약 작업이 작성해요. 06:41 점검·복구 작업이 자동으로 다시 시도해요.'],
      '마감 브리핑': ['cl', '클로드 예약 작업이 작성해요. 15:49·15:55 점검·복구 작업이 자동으로 다시 시도해요.'],
      '장중 시황 뉴스 줄': ['cl', '클로드 예약 작업(매시 26분)이 작성해요. 다음 정시 작업 때 다시 써져요.'],
      '야간선물 마감값': ['gh', '06:00 이후 자동 수집이 1분마다 재시도해요. 끝내 없으면 앱이 입력창을 띄워요.'],
      '분석 장부(종가배팅 기록)': ['gh', '15:10 분석과 함께 기록돼요. 분석통계를 다시 실행하면 함께 채워져요.'],
      '경제지표(PPI·CPI)': ['gh', '매일 09:20 자동 확인이 다시 시도해요.']
    };
    rows.forEach(function (r) {
      var o = OWN[r.n] || ['gh', ''];
      r.own = o[0];
      if (r.st !== 'bad' && r.st !== 'warn') return;
      var late = r.st === 'bad';
      if (r.rep) { r.todo = '최근 7일 동안 ' + r.lateN + '번 늦게 게시됐어요(지금은 게시돼 있어요). <b>반복되는 지연이라 원인을 고치는 게 좋아요</b> — 운영점검 탭 아래 🛠 수정실행 요청을 누르면 클로드가 예약 시각·작업 설정을 점검해 고쳐요.'; return; }
      if (r.posted) { r.todo = '이미 게시됐어요(약속보다 늦게). <b>지금 할 일은 없어요.</b> 다시 실행할 필요도 없어요. 며칠 계속 늦으면 운영점검 탭 아래 🛠 수정실행 요청으로 원인을 고치게 하세요.'; return; }
      r.todo = o[0] === 'cl'
        ? o[1] + (late ? ' <b>복구 시각이 지났는데도 미게시면</b> 운영점검 탭 아래 🛠 수정실행 요청을 누르거나, 클로드 앱의 예약 작업 화면에서 해당 작업을 직접 실행하세요.' : ' <b>지금은 기다리면 돼요.</b>')
        : o[1] + (r.wf ? (late ? ' <b>지금 바로 맞춰야 하면</b> 아래 ⚡ 버튼을 한 번 누르세요.' : ' <b>지금은 기다리면 돼요.</b> 급하면 ⚡ 버튼.') : (late ? ' 계속되면 운영점검 탭 아래 🛠 수정실행 요청을 누르세요.' : ' <b>지금은 기다리면 돼요.</b>'));
    });
    var findings = rows.filter(function (r) { return r.st === 'bad' || r.st === 'warn'; }).map(function (r) { return fnd(r.st, '예약', r.n + ': ' + r.txt, r.note, r.todo, r.wf ? { k: 'dispatch', wf: r.wf.wf, label: r.wf.label, inputs: r.wf.inputs } : null); });
    return { at: now, kind: 'sched', rows: rows, cnt: c, findings: findings, score: Math.max(0, 100 - c.bad * 18 - c.warn * 6), sum: { bad: c.bad, warn: c.warn, ok: c.ok, info: c.idle + c.wait } };
  }

  /* ---------- 조치: 워크플로 실행 / 클로드 요청문 ---------- */
  function dispatch(wf, token, inputs) {
    var body = { ref: 'main' }; if (inputs && Object.keys(inputs).length) body.inputs = inputs;
    return fetch(API + 'actions/workflows/' + wf + '/dispatches', { method: 'POST', headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { if (r.status === 204) return { ok: true }; return r.json().catch(function () { return {}; }).then(function (j) { return { ok: false, status: r.status, msg: j.message || '' }; }); });
  }
  function report(res, title) {
    var L = ['[' + title + ' · ' + fmtT(res.at - 0) + ' (한국시간)] 점검 점수 ' + res.score + '/100 · 문제 ' + res.sum.bad + ' · 주의 ' + res.sum.warn + ' · 정상 ' + res.sum.ok];
    res.findings.filter(function (x) { return x.sev === 'bad' || x.sev === 'warn'; }).forEach(function (x, i) { L.push((i + 1) + '. [' + (x.sev === 'bad' ? '문제' : '주의') + '/' + x.area + '] ' + x.title + (x.detail ? ' — ' + x.detail : '') + (x.fix ? ' ▶ 조치: ' + x.fix : '')); });
    if (L.length === 1) L.push('발견된 문제 없음.');
    if (res.ideas && res.ideas.length) { L.push('', '[성능 향상 제안]'); res.ideas.forEach(function (x, i) { L.push((i + 1) + '. ' + x.t + ' — ' + x.d); }); }
    L.push('', '위 점검 결과에서 문제·주의 항목을 원인부터 분석해 코드로 해결하고, 성능 향상을 위한 보완 사항도 함께 적용해 주세요. 수정 후 다시 점검했을 때 어떻게 달라지는지 알려 주세요.');
    return L.join('\n');
  }

  if (typeof module !== 'undefined' && module.exports) module.exports.AdminAudit = undefined;
  root.AdminAudit = { auditAnalysis: auditAnalysis, auditOps: auditOps, auditSched: auditSched, dispatch: dispatch, report: report, fmtAge: fmtAge, fmtT: fmtT, _t: { expectedKrAsof: expectedKrAsof, expectedUsAsof: expectedUsAsof, selfTest: selfTest, synth: synth, score: score } };
})(typeof window !== 'undefined' ? window : this);
