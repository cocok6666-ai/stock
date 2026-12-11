// ⓒ 2026 아르비스 개발자 · ARVIS. All rights reserved.
/* 12/11 순간포착 서버 푸시 알림(Web Push, RFC 8291 aes128gcm + VAPID RFC 8292)
   - VAPID 키는 서버가 처음 한 번 스스로 만들어 저장소에만 보관(밖으로 나가지 않음). 공개키만 /push/key 로 알려 줌
   - 구독은 저장소 'psub:<해시>' 에 보관, 만료(404·410) 응답이 오면 삭제 */
const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; const b = atob(s); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
const cat = (...a) => { const n = a.reduce((s, x) => s + x.length, 0), o = new Uint8Array(n); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };

export async function vapid(storage) {
  let v = await storage.get('vapid');
  if (v && v.pub && v.jwk) return v;
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const pub = b64u(await crypto.subtle.exportKey('raw', kp.publicKey));
  v = { jwk, pub, at: Date.now() };
  await storage.put('vapid', v);
  return v;
}

async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}

export async function encrypt(sub, payload) {
  const ua = unb64u(sub.keys.p256dh), auth = unb64u(sub.keys.auth);
  const uaKey = await crypto.subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const ikm = await hkdf(auth, ecdh, cat(enc.encode('WebPush: info\0'), ua, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, cat(enc.encode(payload), new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 16, 0]);
  return cat(salt, rs, new Uint8Array([asPub.length]), asPub, ct);
}

async function jwt(v, aud) {
  const h = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const c = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'mailto:iyagogo@kakao.com' })));
  const k = await crypto.subtle.importKey('jwk', v.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, k, enc.encode(h + '.' + c));
  return h + '.' + c + '.' + b64u(sig);
}

async function subId(ep) { return 'psub:' + b64u(await crypto.subtle.digest('SHA-256', enc.encode(ep))).slice(0, 24); }

export async function saveSub(storage, body) {
  const j = JSON.parse(body), s = j && j.sub;
  if (!s || !s.endpoint || !/^https:\/\//.test(s.endpoint) || !s.keys || !s.keys.p256dh || !s.keys.auth) throw new Error('bad sub');
  const id = await subId(s.endpoint);
  if (j.on === false) { await storage.delete(id); return { ok: true, off: true }; }
  await storage.put(id, { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth }, at: Date.now() });
  return { ok: true };
}

export async function sendAll(storage, msg) {
  const v = await vapid(storage);
  const subs = await storage.list({ prefix: 'psub:' });
  const payload = JSON.stringify(msg).slice(0, 3000);
  let ok = 0, gone = 0, fail = 0;
  await Promise.all([...subs].map(async ([id, s]) => {
    try {
      const aud = new URL(s.endpoint).origin;
      const body = await encrypt(s, payload);
      const r = await fetch(s.endpoint, { method: 'POST', body, headers: {
        Authorization: 'vapid t=' + (await jwt(v, aud)) + ', k=' + v.pub,
        'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '900', Urgency: 'high', Topic: String(msg.tag || 'arvis').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'arvis' } });
      if (r.status === 404 || r.status === 410) { await storage.delete(id); gone++; } else if (r.ok) ok++; else fail++;
    } catch (e) { fail++; }
  }));
  return { ok, gone, fail, subs: subs.size };
}
