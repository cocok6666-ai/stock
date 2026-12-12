// 깨비주식 Worker: ① 네이버 조회 프록시 ② 승인 코드 확인 ③ 데이터 중계 ④ 관리자 API
// 바인딩: KV 네임스페이스 변수명 GATE (필수) / 비밀 변수 ADMIN_INIT (관리자 처음 암호, 11자 이상)
// 주소 없이 열면 "naver-proxy ok" 가 보여야 정상입니다.

const ALLOW_ORIGINS = ['https://cocok6666-ai.github.io'];
const ALLOW_HOSTS = ['m.stock.naver.com', 'api.stock.naver.com', 'polling.finance.naver.com', 'ac.stock.naver.com'];
const MAX_BYTES = 2 * 1024 * 1024;
const RAW = 'https://raw.githubusercontent.com/cocok6666-ai/stock/';
const MAIN_FILES = ['stocks.json', 'stocks_us.json', 'stats.json', 'brief.json', 'brief_status.json', 'night.json', 'ppi.json', 'close.json', 'live.json'];
const DATA_FILES = /^(quotes|rt|q\d{1,3})\.json$/;
const MAX_DEV = 2;
const VER = '2026-12-12.6'; // 관리자 화면에서 서버 코드가 최신인지 확인하는 표시
const ALPHA = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const enc = new TextEncoder();

function cors(origin) {
  const ok = ALLOW_ORIGINS.includes(origin);
  return ok
    ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': '*', 'Access-Control-Max-Age': '86400', Vary: 'Origin' }
    : { Vary: 'Origin' };
}
function J(obj, status, c) {
  return new Response(JSON.stringify(obj), { status: status || 200, headers: { ...c, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
async function hmac(key, msg) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
}
function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
function kstDay() {
  return new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
}
/* 12/12 접속 기록: 코드별 날짜마다 처음·마지막 접속 시각, 접속 신호 횟수(5분 단위), 기기 — 최근 40일만 보관(코드 기록 안에 저장해 추가 쓰기 없음) */
function logHit(rec, d) {
  const t = new Date(Date.now() + 9 * 3600e3).toISOString(), day = t.slice(0, 10), hm = t.slice(11, 16);
  const H = rec.hist || (rec.hist = {});
  const first = !H[day];
  const h = H[day] || (H[day] = { f: hm, l: hm, c: 0, d: [] });
  h.l = hm; h.c++;
  const s = d.id.slice(0, 6);
  if (!h.d.includes(s)) h.d.push(s);
  const ks = Object.keys(H).sort();
  while (ks.length > 40) delete H[ks.shift()];
  return first;
}
/* 12/12 오늘 접속자 수(앱 상태줄 숫자 = 관리센터 '하루 동안 접속'): 날짜별 접속 코드 번호 목록, 코드마다 하루 첫 접속 때 한 번만 기록 */
async function markDay(env, n) {
  const k = 'day:' + kstDay();
  const L = (await env.GATE.get(k, { type: 'json' })) || [];
  if (L.includes(n)) return;
  L.push(n);
  await env.GATE.put(k, JSON.stringify(L), { expirationTtl: 45 * 86400 });
}
function normCode(s) {
  s = String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return s.length === 8 && [...s].every((ch) => ALPHA.includes(ch)) ? s : '';
}
function newCode() {
  const r = crypto.getRandomValues(new Uint8Array(8));
  let s = '';
  for (let i = 0; i < 8; i++) s += ALPHA[r[i] % ALPHA.length];
  return s;
}
const fmt = (s) => s.slice(0, 4) + '-' + s.slice(4);
function pwOk(p) {
  return typeof p === 'string' && p.length >= 11 && p.length <= 100 && /[A-Za-z]/.test(p) && /\d/.test(p) && /[^A-Za-z0-9]/.test(p);
}

// 실패 횟수 제한 (Cache API · KV 쓰기 한도를 쓰지 않음)
async function fails(ip, b) {
  const r = await caches.default.match(new Request('https://rl.local/' + b + '/' + ip));
  return r ? parseInt(await r.text(), 10) || 0 : 0;
}
async function addFail(ip, b) {
  const n = (await fails(ip, b)) + 1;
  await caches.default.put(new Request('https://rl.local/' + b + '/' + ip), new Response(String(n), { headers: { 'Cache-Control': 'max-age=600' } }));
}

// 코드 기록 저장 (목록 화면용 요약은 KV 메타데이터에 같이 저장: 무료 요금제는 요청당 KV 호출 50회 제한)
function putRec(env, key, rec) {
  const meta = { n: rec.n, label: rec.label || '', off: !!rec.off, used: rec.used || '', created: rec.created || '', devs: rec.devs.map((d) => ({ s: d.id.slice(0, 6), name: d.name, at: d.at, ls: d.ls || 0 })) };
  return env.GATE.put(key, JSON.stringify(rec), { metadata: meta });
}

async function pepper(env, create) {
  let p = await env.GATE.get('cfg:pepper', { cacheTtl: 3600 });
  if (!p && create) {
    p = hex(crypto.getRandomValues(new Uint8Array(24)));
    await env.GATE.put('cfg:pepper', p);
  }
  return p;
}
async function enforced(env) {
  return (await env.GATE.get('cfg:enforce', { cacheTtl: 60 })) === '1';
}
async function codeKey(env, code, create) {
  const p = await pepper(env, create);
  return p ? 'c:' + (await hmac(p, 'code|' + code)) : null;
}

// 코드+기기 확인 (요청 헤더 X-Code, X-Dev)
async function authOK(request, env, ctx) {
  const code = normCode(request.headers.get('X-Code'));
  const dev = String(request.headers.get('X-Dev') || '');
  if (!code || !/^[0-9a-f]{16,64}$/.test(dev)) return false;
  const key = await codeKey(env, code, false);
  if (!key) return false;
  const rec = await env.GATE.get(key, { type: 'json', cacheTtl: 30 });
  if (!rec || rec.off || !rec.devs.some((d) => d.id === dev)) return false;
  const today = kstDay();
  if (rec.used !== today) {
    // 캐시된 옛 기록을 덮어쓰면 관리자가 방금 바꾼 이름·차단이 사라지므로, 최신 기록을 다시 읽어 날짜만 바꾼다
    ctx.waitUntil(
      (async () => {
        const fresh = await env.GATE.get(key, { type: 'json' });
        if (fresh && fresh.used !== today) {
          fresh.used = today;
          await putRec(env, key, fresh);
        }
      })()
    );
  }
  return true;
}

async function adminOK(request, env) {
  const pw = String(request.headers.get('X-Admin') || '');
  if (!pw) return false;
  const p = await pepper(env, false);
  const stored = await env.GATE.get('cfg:pw');
  if (stored && p) return same(stored, await hmac(p, 'admin|' + pw));
  const init = String(env.ADMIN_INIT || '');
  return init.length >= 11 && same(init, pw);
}

// ---------- 카카오톡 "나에게 보내기" 알림 ----------
// 비밀 변수: KAKAO_KEY(REST API 키) [, KAKAO_SECRET(Client Secret을 켠 경우)]. 갱신 토큰은 KV(cfg:kk_rt)에 저장·자동 교체된다.
async function kakaoToken(env, params) {
  const body = new URLSearchParams({ client_id: env.KAKAO_KEY, ...params });
  if (env.KAKAO_SECRET) body.set('client_secret', env.KAKAO_SECRET);
  const r = await fetch('https://kauth.kakao.com/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' }, body });
  return r.json().catch(() => ({}));
}
async function kakaoSend(env, text) {
  if (!env.KAKAO_KEY || !env.GATE) return { ok: false, e: 'nokey' };
  const rt = await env.GATE.get('cfg:kk_rt');
  if (!rt) return { ok: false, e: 'noconn' };
  const t = await kakaoToken(env, { grant_type: 'refresh_token', refresh_token: rt });
  if (!t.access_token) return { ok: false, e: 'token', d: t.error_description || t.error || '' };
  if (t.refresh_token && t.refresh_token !== rt) await env.GATE.put('cfg:kk_rt', t.refresh_token);
  const link = 'https://cocok6666-ai.github.io/stock/admin.html';
  const tpl = { object_type: 'text', text: String(text).slice(0, 300), link: { web_url: link, mobile_web_url: link }, button_title: '관리 센터' };
  const r = await fetch('https://kapi.kakao.com/v2/api/talk/memo/default/send', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + t.access_token, 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
    body: new URLSearchParams({ template_object: JSON.stringify(tpl) }),
  });
  const j = await r.json().catch(() => ({}));
  return r.ok && j.result_code === 0 ? { ok: true } : { ok: false, e: 'send', d: j.msg || r.status };
}
// 장중 시세가 오래 멈췄는지 확인해 카카오톡으로 알린다(같은 문제는 60분에 한 번만).
async function watchAlert(env) {
  if (!env.KAKAO_KEY || !env.GATE) return;
  const t = new Date(Date.now() + 9 * 3600e3);
  const dow = t.getUTCDay();
  const hm = t.getUTCHours() * 100 + t.getUTCMinutes();
  if (dow === 0 || dow === 6 || hm < 915 || hm > 1530) return; // 국내 정규장 시간만 감시
  let msg = '';
  try {
    const r = await fetch(RAW + 'data/quotes.json', { cf: { cacheTtl: 0 } });
    if (!r.ok) msg = '시세 파일을 읽지 못했습니다(' + r.status + ').';
    else {
      const j = await r.json();
      const up = Date.parse(j.updated || '');
      const min = isFinite(up) ? Math.round((Date.now() - up) / 60000) : 999;
      if (min >= 20) msg = '장중 시세 갱신이 ' + min + '분째 멈춰 있습니다.';
    }
  } catch (e) {
    msg = '시세 감시 중 오류: ' + String(e && e.message || e).slice(0, 60);
  }
  if (!msg) return;
  const last = parseInt((await env.GATE.get('cfg:kk_last')) || '0', 10);
  if (Date.now() - last < 60 * 60e3) return;
  await env.GATE.put('cfg:kk_last', String(Date.now()));
  await kakaoSend(env, '🚨 깨비주식 알림\n' + msg + '\n관리 센터에서 수정실행을 눌러 주세요.');
}

// 앱 사용 기기(코드+기기) 또는 관리자 암호(X-Admin)면 통과 — 관리 센터 점검이 승인 모드에서도 프록시를 확인할 수 있게 한다
async function proxyAuth(request, env, ctx) {
  if (await authOK(request, env, ctx)) return true;
  return request.headers.get('X-Admin') ? adminOK(request, env) : false;
}

async function body(request) {
  try {
    return await request.json();
  } catch (e) {
    return {};
  }
}

async function listCodes(env, light) {
  const out = [];
  let cursor;
  do {
    const r = await env.GATE.list({ prefix: 'c:', cursor });
    for (const k of r.keys) out.push({ h: k.name.slice(2), ...(k.metadata || { n: 0, devs: [] }) });
    cursor = r.list_complete ? null : r.cursor;
  } while (cursor);
  // KV 목록(list)이 방금 쓴 코드를 늦게 보여주거나 놓칠 수 있어, 별도 색인(cfg:idx)에 적어 둔 코드를 직접 읽어 보충한다
  if (light) return out;
  try {
    const idx = (await env.GATE.get('cfg:idx', { type: 'json' })) || {};
    const have = new Set(out.map((x) => x.h));
    const miss = Object.keys(idx).filter((h) => !have.has(h)).slice(0, 40);
    for (const h of miss) {
      const rec = await env.GATE.get('c:' + h, { type: 'json' });
      if (rec) out.push({ h, n: rec.n, label: rec.label || '', off: !!rec.off, used: rec.used || '', created: rec.created || '', devs: (rec.devs || []).map((d) => ({ s: d.id.slice(0, 6), name: d.name, at: d.at, ls: d.ls || 0 })) });
    }
  } catch (e) {}
  // 12/12 KV 목록의 메타데이터는 몇 분씩 늦게 갱신될 수 있어 '접속 중'이 늦게 뜬다 → 기기가 있는 코드는 원본을 직접 읽어 최신 접속 시각(ls)으로 바꾼다(20개씩 병렬)
  try {
    const used = out.filter((x) => x.devs && x.devs.length);
    for (let i = 0; i < used.length; i += 20) {
      await Promise.all(used.slice(i, i + 20).map(async (x) => {
        const rec = await env.GATE.get('c:' + x.h, { type: 'json' });
        if (rec) { x.off = !!rec.off; x.label = rec.label || ''; x.devs = (rec.devs || []).map((d) => ({ s: d.id.slice(0, 6), name: d.name, at: d.at, ls: d.ls || 0 })); }
      }));
    }
  } catch (e) {}
  return out.sort((x, y) => (x.n || 0) - (y.n || 0));
}

async function admin(request, env, c, path, ip) {
  if ((await fails(ip, 'adm')) >= 8) return J({ e: 'locked' }, 429, c);
  if (!(await adminOK(request, env))) {
    await addFail(ip, 'adm');
    return J({ e: 'auth' }, 401, c);
  }
  const b = await body(request);
  const act = path.slice(3);
  await pepper(env, true);
  if (act === 'list') {
    const items = await listCodes(env);
    return J({ enforce: await enforced(env), max: MAX_DEV, items }, 200, c);
  }
  if (act === 'access') {   /* 12/12 관리센터 '접속 현황': 코드별 접속 기록 */
    /* 12/12 빠르게: 기기가 등록된(한 번이라도 쓴) 코드만, 20개씩 동시에 읽기 — 예전엔 100개를 하나씩 차례로 읽어 15초 걸림 */
    const items = (await listCodes(env)).filter((x) => x.devs && x.devs.length), out = [];
    for (let i = 0; i < items.length; i += 20) {
      const recs = await Promise.all(items.slice(i, i + 20).map((x) => env.GATE.get('c:' + x.h, { type: 'json' }).catch(() => null)));
      for (const rec of recs) {
        if (!rec || !rec.hist) continue;
        out.push({ n: rec.n, label: rec.label || '', off: !!rec.off, devs: (rec.devs || []).map((d) => ({ s: d.id.slice(0, 6), name: d.name, ls: d.ls || 0 })), hist: rec.hist });
      }
    }
    return J({ now: Date.now(), items: out }, 200, c);
  }
  async function add(codes, start, fresh, nums) {
    const items = await listCodes(env, true);
    const have = new Map(items.map((x) => [x.h, x.n]));
    const p = await pepper(env, true);
    const idx = (await env.GATE.get('cfg:idx', { type: 'json' })) || {};
    for (const h of Object.keys(idx)) if (!have.has(h)) have.set(h, idx[h]);
    // 번호는 기존 최대 번호 다음부터. (같은 키를 연속으로 쓰면 1초 제한에 걸리므로 별도 카운터 키는 쓰지 않음)
    let n = Math.max(0, (parseInt(start, 10) || 1) - 1, ...[...have.values()].map((v) => v || 0));
    let added = 0;
    let fixed = 0;
    let dirty = false;
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i];
      const want = Array.isArray(nums) && Number.isInteger(nums[i]) && nums[i] >= 1 && nums[i] <= 9999 ? nums[i] : 0; // 파일에 적힌 번호(001…)
      const h = await hmac(p, 'code|' + code);
      let ex = null;
      if (!fresh && (!have.has(h) || (want && have.get(h) !== want))) {
        // 목록에 안 보여도 이미 저장돼 있을 수 있다 → 있으면 덮어쓰지 않는다(기기·이름 기록 보존)
        ex = await env.GATE.get('c:' + h, { type: 'json' });
        if (ex) have.set(h, ex.n);
      }
      if (have.has(h)) {
        if (ex && want && ex.n !== want) {
          ex.n = want; // 번호만 파일 번호에 맞춘다(다른 기록은 그대로)
          await putRec(env, 'c:' + h, ex);
          have.set(h, want);
          fixed++;
        }
        if (idx[h] !== have.get(h)) {
          idx[h] = have.get(h);
          dirty = true;
        }
        continue;
      }
      const num = want || ++n;
      if (num > n) n = num;
      await putRec(env, 'c:' + h, { n: num, label: '', off: false, created: kstDay(), used: '', devs: [] });
      idx[h] = num;
      dirty = true;
      added++;
    }
    if (dirty) await env.GATE.put('cfg:idx', JSON.stringify(idx));
    return { added, fixed, last: n };
  }
  if (act === 'gen') {
    const cnt = Math.max(1, Math.min(30, parseInt(b.count, 10) || 1));
    const codes = [];
    while (codes.length < cnt) {
      const x = newCode();
      if (!codes.includes(x)) codes.push(x);
    }
    const r = await add(codes, b.start, true);
    return J({ added: r.added, last: r.last, codes: codes.map(fmt) }, 200, c);
  }
  if (act === 'import') {
    const raw = (Array.isArray(b.codes) ? b.codes : []).map(normCode);
    const nums0 = Array.isArray(b.nums) ? b.nums.map((x) => parseInt(x, 10)) : [];
    const seen = new Set();
    const codes = [];
    const nums = [];
    raw.forEach((cd, i) => {
      if (cd && !seen.has(cd)) {
        seen.add(cd);
        codes.push(cd);
        nums.push(nums0[i]);
      }
    });
    codes.splice(16);
    const r = await add(codes, b.start, false, nums);
    return J({ added: r.added, fixed: r.fixed, last: r.last, total: codes.length }, 200, c);
  }
  if (act === 'check') {
    const codes = [...new Set((Array.isArray(b.codes) ? b.codes : []).map(normCode).filter(Boolean))].slice(0, 16);
    const p = await pepper(env, true);
    const missing = [];
    for (const code of codes) {
      if (!(await env.GATE.get('c:' + (await hmac(p, 'code|' + code))))) missing.push(code);
    }
    return J({ total: codes.length, missing }, 200, c);
  }
  if (act === 'set' || act === 'deldev') {
    const h = String(b.h || '');
    if (!/^[0-9a-f]{64}$/.test(h)) return J({ e: 'bad' }, 400, c);
    const rec = await env.GATE.get('c:' + h, { type: 'json' });
    if (!rec) return J({ e: 'none' }, 404, c);
    if (act === 'set') {
      if (typeof b.label === 'string') rec.label = b.label.slice(0, 30);
      if (typeof b.off === 'boolean') rec.off = b.off;
    } else if (b.all) rec.devs = [];
    else rec.devs = rec.devs.filter((d) => d.id.slice(0, 6) !== String(b.s || ''));
    await putRec(env, 'c:' + h, rec);
    return J({ ok: 1 }, 200, c);
  }
  if (act === 'enforce') {
    await env.GATE.put('cfg:enforce', b.on ? '1' : '0');
    return J({ ok: 1, enforce: !!b.on }, 200, c);
  }
  if (act === 'pw') {
    const np = String(b.new || '');
    if (!pwOk(np)) return J({ e: 'policy' }, 400, c);
    if (np === String(request.headers.get('X-Admin') || '')) return J({ e: 'same' }, 400, c);
    await env.GATE.put('cfg:pw', await hmac(await pepper(env, true), 'admin|' + np));
    return J({ ok: 1 }, 200, c);
  }
  if (act === 'find') {
    const code = normCode(b.code);
    if (!code) return J({ e: 'bad' }, 400, c);
    const key = await codeKey(env, code, false);
    const rec = key ? await env.GATE.get(key, { type: 'json' }) : null;
    return rec ? J({ ok: 1, h: key.slice(2), n: rec.n }, 200, c) : J({ e: 'none' }, 404, c);
  }
  if (act === 'kakaourl') {
    if (!env.KAKAO_KEY) return J({ e: 'nokey' }, 400, c);
    const ru = String(b.redirect || '');
    if (!ALLOW_ORIGINS.some((o) => ru.startsWith(o + '/'))) return J({ e: 'bad' }, 400, c);
    return J({ url: 'https://kauth.kakao.com/oauth/authorize?client_id=' + encodeURIComponent(env.KAKAO_KEY) + '&redirect_uri=' + encodeURIComponent(ru) + '&response_type=code&scope=talk_message' }, 200, c);
  }
  if (act === 'kakao') {
    if (!env.KAKAO_KEY) return J({ e: 'nokey' }, 400, c);
    const ru = String(b.redirect || '');
    if (!ALLOW_ORIGINS.some((o) => ru.startsWith(o + '/')) || !b.code) return J({ e: 'bad' }, 400, c);
    const t = await kakaoToken(env, { grant_type: 'authorization_code', redirect_uri: ru, code: String(b.code) });
    if (!t.refresh_token) return J({ e: 'token', d: t.error_description || t.error || '' }, 400, c);
    await env.GATE.put('cfg:kk_rt', t.refresh_token);
    return J(await kakaoSend(env, '✅ 깨비주식 카카오톡 알림이 연결되었습니다.'), 200, c);
  }
  if (act === 'kakaotest') return J(await kakaoSend(env, '🔔 깨비주식 테스트 알림입니다.'), 200, c);
  if (act === 'kakaost') return J({ key: !!env.KAKAO_KEY, conn: !!(await env.GATE.get('cfg:kk_rt')) }, 200, c);
  if (act === 'ping') return J({ ok: 1, v: VER }, 200, c);
  return J({ e: 'unknown' }, 404, c);
}

async function gate(request, env, ctx, c, path, ip) {
  if (path === '/g/status') return J({ enforce: await enforced(env) }, 200, c);
  if (path === '/g/today') {   /* 12/12 관리센터 '접속 현황'과 같은 방식(코드별 접속 기록에 오늘이 있는 코드 수)으로 센다 — 예전 날짜 목록 키는 동시 접속 때 덮어써져 숫자가 빠졌음. 2분 캐시 */
    const d = kstDay(), ck = await env.GATE.get('cache:today', { type: 'json' }).catch(() => null);
    if (ck && ck.d === d && Date.now() - ck.t < 120e3) return J({ n: ck.n, d }, 200, c);
    const items = (await listCodes(env)).filter((x) => x.devs && x.devs.length);
    let n = 0;
    for (let i = 0; i < items.length; i += 20) {
      const recs = await Promise.all(items.slice(i, i + 20).map((x) => env.GATE.get('c:' + x.h, { type: 'json' }).catch(() => null)));
      for (const rec of recs) if (rec && rec.hist && rec.hist[d]) n++;
    }
    await env.GATE.put('cache:today', JSON.stringify({ d, n, t: Date.now() })).catch(() => {});
    return J({ n, d }, 200, c);
  }
  if (request.method !== 'POST') return J({ e: 'method' }, 405, c);
  if ((await fails(ip, 'lg')) >= 10) return J({ e: 'locked' }, 429, c);
  const b = await body(request);
  const code = normCode(b.code);
  const dev = String(b.dev || '');
  if (!code || !/^[0-9a-f]{16,64}$/.test(dev)) {
    await addFail(ip, 'lg');
    return J({ e: 'invalid' }, 401, c);
  }
  const key = await codeKey(env, code, false);
  const rec = key ? await env.GATE.get(key, { type: 'json' }) : null;
  if (!rec || rec.off) {
    await addFail(ip, 'lg');
    return J({ e: rec ? 'off' : 'invalid' }, 401, c);
  }
  if (path === '/g/rm') {
    rec.devs = rec.devs.filter((d) => d.id.slice(0, 6) !== String(b.s || ''));
    await putRec(env, key, rec);
    return J({ ok: 1 }, 200, c);
  }
  if (path === '/g/login' || path === '/g/check') {
    const has = rec.devs.some((d) => d.id === dev);
    const uname = String(b.user || '').replace(/[\u0000-\u001f<>"]/g, '').trim().slice(0, 16);
    if (!has) {
      if (path === '/g/check') return J({ e: 'nodev' }, 401, c);
      if (!uname) return J({ e: 'name' }, 400, c);
      if (rec.devs.length >= MAX_DEV) return J({ e: 'full', devs: rec.devs.map((d) => ({ s: d.id.slice(0, 6), name: d.name, at: d.at })) }, 409, c);
      rec.devs.push({ id: dev, name: String(b.name || '').slice(0, 30), at: kstDay(), ls: Date.now() });
      if (logHit(rec, rec.devs[rec.devs.length - 1])) await markDay(env, rec.n);
      rec.used = kstDay();
      if (!rec.label && uname) rec.label = uname; // 사용자가 입력한 이름을 '받은 사람' 칸에 자동 입력 (관리자가 이미 적은 이름은 유지)
      await putRec(env, key, rec);
    } else {
      /* 12/12 관리센터 '접속 중' 표시: 기기별 마지막 접속 시각(5분에 한 번만 저장해 쓰기 횟수 절약) */
      const d = rec.devs.find((x) => x.id === dev);
      let dirty = false;
      let nd = false;
      if (d && (!d.ls || Date.now() - d.ls > 3 * 60e3)   /* 12/12 앱은 4분마다 신호 → 서버는 3분 간격으로 저장(건너뜀 방지) */) { d.ls = Date.now(); dirty = true; nd = logHit(rec, d); }
      if (path === '/g/login' && uname && !rec.label) { rec.label = uname; dirty = true; }
      if (dirty) await putRec(env, key, rec);
      if (nd || (d && dirty)) await markDay(env, rec.n);   /* 첫 접속이거나 5분 신호 때(이미 있으면 읽기만) — 기록 시작 전 접속자도 반영 */
    }
    return J({ ok: 1 }, 200, c);
  }
  return J({ e: 'unknown' }, 404, c);
}

export default {
  // Cloudflare Cron Trigger(5분마다)가 GitHub 시세 수집 워크플로를 깨운다. 비밀 변수 GH_TOKEN(Actions: write)이 없으면 아무 일도 하지 않는다.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(watchAlert(env));
    if (!env.GH_TOKEN) return;
    const t = new Date(Date.now() + 9 * 3600e3);
    const dow = t.getUTCDay();
    const hm = t.getUTCHours() * 100 + t.getUTCMinutes();
    if (dow === 0 || (dow === 6 && hm >= 700) || (dow === 1 && hm < 650)) return; // 월 06:50 ~ 토 06:50 (워크플로의 수집 구간과 같음)
    ctx.waitUntil(
      fetch('https://api.github.com/repos/cocok6666-ai/stock/actions/workflows/quotes.yml/dispatches', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + env.GH_TOKEN, Accept: 'application/vnd.github+json', 'User-Agent': 'kkaebi-worker', 'Content-Type': 'application/json' },
        body: JSON.stringify({ ref: 'main' }),
      }).catch(() => {})
    );
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const c = cors(origin);
    const okOrigin = ALLOW_ORIGINS.includes(origin);
    const ip = request.headers.get('CF-Connecting-IP') || 'x';
    if (request.method === 'OPTIONS') return new Response(null, { status: okOrigin ? 204 : 403, headers: c });
    const path = url.pathname;

    if (path.startsWith('/a/') || path.startsWith('/g/')) {
      if (!okOrigin) return new Response('forbidden origin', { status: 403, headers: c });
      if (!env.GATE) return J({ e: 'nokv' }, 500, c);
      return path.startsWith('/a/') ? admin(request, env, c, path, ip) : gate(request, env, ctx, c, path, ip);
    }

    if (request.method !== 'GET') return new Response('method not allowed', { status: 405, headers: c });

    if (path.startsWith('/d/')) {
      if (!okOrigin) return new Response('forbidden origin', { status: 403, headers: c });
      if (env.GATE && (await enforced(env)) && !(await proxyAuth(request, env, ctx))) return J({ e: 'auth' }, 401, c);
      const m = path.match(/^\/d\/(data|main)\/([A-Za-z0-9_]+\.json)$/);
      if (!m || (m[1] === 'data' ? !DATA_FILES.test(m[2]) : !MAIN_FILES.includes(m[2]))) return J({ e: 'file' }, 404, c);
      const r = await fetch(RAW + m[1] + '/' + m[2], { cf: { cacheTtl: 20, cacheEverything: true } });
      if (!r.ok) return J({ e: 'upstream' }, r.status === 404 ? 404 : 502, c);
      return new Response(await r.arrayBuffer(), { status: 200, headers: { ...c, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
    }

    const u = url.searchParams.get('u');
    if (!u) return new Response('naver-proxy ok', { status: 200, headers: { ...c, 'Content-Type': 'text/plain; charset=utf-8' } });
    if (!okOrigin) return new Response('forbidden origin', { status: 403, headers: c });
    if (env.GATE && (await enforced(env)) && !(await proxyAuth(request, env, ctx))) return J({ e: 'auth' }, 401, c);

    let target;
    try {
      target = new URL(u);
    } catch (e) {
      return new Response('bad url', { status: 400, headers: c });
    }
    if (target.protocol !== 'https:' || target.username || target.password || !ALLOW_HOSTS.includes(target.hostname)) {
      return new Response('host not allowed', { status: 400, headers: c });
    }
    try {
      const r = await fetch(target.toString(), {
        redirect: 'manual',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36',
          Accept: 'application/json, text/plain, */*',
          'Accept-Language': 'ko-KR,ko;q=0.9',
          Referer: 'https://m.stock.naver.com/',
        },
        cf: { cacheTtl: 30, cacheEverything: true },
      });
      if (r.status >= 300 && r.status < 400) return new Response('redirect blocked', { status: 502, headers: c });
      const buf = await r.arrayBuffer();
      if (buf.byteLength > MAX_BYTES) return new Response('response too large', { status: 502, headers: c });
      return new Response(buf, { status: r.status, headers: { ...c, 'Content-Type': r.headers.get('Content-Type') || 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=30' } });
    } catch (e) {
      return new Response('upstream error', { status: 502, headers: c });
    }
  },
};
