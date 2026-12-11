// ⓒ 2026 아르비스 개발자 · ARVIS. All rights reserved.
// 아르비스 시세 수집 서버(Cloudflare Worker + Durable Object)
//  - Feed(Durable Object)가 알람으로 스스로 반복: 장중 15초마다 시세, 1분마다 전 종목 등락률
//  - 매분 예약 실행(cron)이 Feed 를 깨워 알람이 끊기지 않게 함(이중 안전장치)
//  - GET /quotes.json · /rt.json · /health  (앱 주소에서만 CORS 허용)
//  병행 운영 1단계: GitHub 수집은 그대로 두고 같은 숫자가 나오는지 비교한다.
import { collectQuotes } from './quotes.js';
import { collectRt } from './rt.js';
import { kst } from './util.js';
import { vapid, saveSub, sendAll } from './push.js';

const ORIGINS = ['https://cocok6666-ai.github.io', 'http://localhost', 'http://127.0.0.1'];

function cors(req) {
  const o = req.headers.get('Origin') || '';
  const ok = ORIGINS.some((x) => o === x || o.startsWith(x + ':'));
  return {
    'Access-Control-Allow-Origin': ok ? o : ORIGINS[0],
    'Access-Control-Allow-Methods': 'GET, OPTIONS',   /* POST /pub/* 는 워크플로(서버 간) 전용 — 브라우저 허용 안 함 */
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

/* 장 시간 판단(KST): 국내 08:00~20:10(NXT 포함), 미국 시간대는 밤~새벽 → 1분 간격으로 충분 */
function cadence(now) {
  const k = kst(now), h = k.hmn, wd = k.wd;
  const weekday = wd < 5;
  const core = weekday && h >= 800 && h < 2010;              // 국내 정규·NXT
  const night = (weekday && h >= 2010) || (wd < 5 && h < 800) || (wd === 5 && h < 700); // 미국·야간
  return { quotesMs: core ? 15000 : night ? 60000 : 300000, rtEvery: core ? 4 : 0, usEvery: 20 };
}

export class Feed {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.mem = null;
  }
  async load() {
    if (!this.mem) this.mem = (await this.state.storage.get('mem')) || { tick: 0 };
    return this.mem;
  }
  async ensureAlarm() {
    const a = await this.state.storage.getAlarm();
    if (!a || a < Date.now() - 5000) await this.state.storage.setAlarm(Date.now() + 1000);
  }
  async alarm() {
    const now = Date.now(), c = cadence(now), M = await this.load();
    M.tick = (M.tick || 0) + 1;
    const t0 = Date.now();
    try {
      const q = await collectQuotes(M.quotes);
      if (q && Object.keys(q.items).length >= 10) { M.quotes = q; M.qok = now; }
      M.qerr = q && q.errors && q.errors.length ? q.errors.slice(0, 5) : [];
    } catch (e) { M.qerr = [String(e && e.message || e)]; }
    if (c.rtEvery && M.tick % c.rtEvery === 0 || !M.rt) {
      try {
        const withUs = !M.rt || M.tick % c.usEvery === 0;
        const r = await collectRt(M.rt && M.rt.us, withUs);
        M.rt = r.rt; if (r.full) M.full = r.full; M.rok = now; M.rerr = '';
      } catch (e) { M.rerr = String(e && e.message || e); }
    }
    M.ms = Date.now() - t0;
    await this.state.storage.put('mem', M);
    await this.state.storage.setAlarm(now + c.quotesMs);
  }
  async fetch(req) {
    const u = new URL(req.url), M = await this.load();
    await this.ensureAlarm();
    const H = Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, cors(req));
    /* 12/10 분석 자료 즉시 게시: GitHub 커밋·Pages 배포(1~4분)를 기다리지 않고, 계산이 끝나는 즉시 워크플로가 여기에 올린다 */
    const PUB = { '/stats.json': 'pub_stats' };
    /* 12/11 순간포착 푸시 알림: 공개키 조회 · 기기 구독 등록/해지(앱, text/plain 으로 보내 사전 요청 없음) · 발송(워크플로 전용, X-Pub) */
    if (u.pathname === '/push/key') { const v = await vapid(this.state.storage); return new Response(JSON.stringify({ k: v.pub }), { headers: H }); }
    if (u.pathname === '/push/sub' && req.method === 'POST') {
      const b = await req.text(); if (b.length > 4000) return new Response('{"error":"size"}', { status: 400, headers: H });
      try { return new Response(JSON.stringify(await saveSub(this.state.storage, b)), { headers: H }); } catch (e) { return new Response('{"error":"bad"}', { status: 400, headers: H }); }
    }
    if (u.pathname === '/pub/push' && req.method === 'POST') {
      if (!this.env.PUB_KEY || req.headers.get('X-Pub') !== this.env.PUB_KEY) return new Response('{"error":"forbidden"}', { status: 403, headers: H });
      let m; try { m = JSON.parse(await req.text()); } catch (e) { return new Response('{"error":"json"}', { status: 400, headers: H }); }
      const r = await sendAll(this.state.storage, { title: String(m.title || '⚡ 순간포착').slice(0, 60), body: String(m.body || '').slice(0, 200), tag: String(m.tag || 'chase'), url: String(m.url || './?open=chase') });
      return new Response(JSON.stringify(r), { headers: H });
    }
    if (u.pathname === '/push/count') { const L = await this.state.storage.list({ prefix: 'psub:' }); return new Response(JSON.stringify({ subs: L.size }), { headers: H }); }
    if (req.method === 'POST' && u.pathname.startsWith('/pub/')) {
      const key = PUB['/' + u.pathname.slice(5)];
      if (!key || !this.env.PUB_KEY || req.headers.get('X-Pub') !== this.env.PUB_KEY) return new Response('{"error":"forbidden"}', { status: 403, headers: H });
      const body = await req.text();
      if (body.length < 100 || body.length > 1800000) return new Response('{"error":"size"}', { status: 400, headers: H });
      try { JSON.parse(body); } catch (e) { return new Response('{"error":"json"}', { status: 400, headers: H }); }
      await this.state.storage.put(key, body);
      await this.state.storage.put(key + '_at', Date.now());
      return new Response(JSON.stringify({ ok: true, bytes: body.length, at: kst(Date.now()).iso }), { headers: H });
    }
    if (PUB[u.pathname]) {
      const b = await this.state.storage.get(PUB[u.pathname]);
      if (!b) return new Response('{"error":"empty"}', { status: 404, headers: H });
      return new Response(b, { headers: H });
    }
    if (u.pathname === '/quotes.json') return new Response(JSON.stringify(M.quotes || {}), { headers: H });
    if (u.pathname === '/rt.json') return new Response(JSON.stringify(M.rt || {}), { headers: H });
    if (u.pathname === '/health') {
      const a = await this.state.storage.getAlarm();
      return new Response(JSON.stringify({ ok: !!M.qok, tick: M.tick, quotesAt: M.qok ? kst(M.qok).iso : null, rtAt: M.rok ? kst(M.rok).iso : null,
        ms: M.ms, nextAlarm: a ? kst(a).iso : null, qerr: M.qerr || [], rerr: M.rerr || '', items: M.quotes ? Object.keys(M.quotes.items).length : 0,
        rtKr: M.rt ? Object.keys(M.rt.kr || {}).length : 0, rtUs: M.rt ? Object.keys(M.rt.us || {}).length : 0 }), { headers: H });
    }
    return new Response('{"error":"not found"}', { status: 404, headers: H });
  }
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors(req) });
    const id = env.FEED.idFromName('main');
    return env.FEED.get(id).fetch(req);
  },
  async scheduled(ev, env, ctx) {
    // 매분: Feed 를 깨워 알람이 살아 있는지 확인(끊겼으면 다시 걸기)
    const id = env.FEED.idFromName('main');
    ctx.waitUntil(env.FEED.get(id).fetch('https://feed/health'));
  },
};
