#!/usr/bin/env node
/* 관리 센터 점검을 명령줄에서 실행 (수정실행 작업·개발용). 사용: node scripts/audit_cli.js [ana|ops|all] [--json]
   저장소 루트에서 실행해야 한다(stats.json 등을 현재 폴더에서 읽는다). 네이버 수집 경로 점검은 Worker가 필요해 건너뛴다. */
// 프록시를 거치는 환경(클라우드 작업 등)에서는 Node fetch가 HTTPS_PROXY를 무시해 GitHub·자료 조회가 'fetch failed'가 되므로, 프록시 사용을 켜고 한 번 다시 실행한다.
if ((process.env.HTTPS_PROXY || process.env.https_proxy) && !process.env.NODE_USE_ENV_PROXY) {
  const r = require('child_process').spawnSync(process.execPath, [...process.execArgv, ...process.argv.slice(1)], { stdio: 'inherit', env: { ...process.env, NODE_USE_ENV_PROXY: '1' } });
  process.exit(r.status === null ? 2 : r.status);
}
const path = require('path');
const A = require(path.join(__dirname, '..', 'admin-audit.js')).AdminAudit;
(async () => {
  const kind = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'all', asJson = process.argv.includes('--json');
  const out = {};
  if (kind === 'ana' || kind === 'all') out.ana = await A.auditAnalysis({});
  if (kind === 'ops' || kind === 'all') out.ops = await A.auditOps({ noProbe: true });
  if (kind === 'sched' || kind === 'all') out.sched = await A.auditSched({});
  if (asJson) { console.log(JSON.stringify(out, null, 1)); return; }
  for (const k of Object.keys(out)) {
    const r = out[k];
    if (k === 'sched') { console.log('[예약 점검] 점수 ' + r.score + ' · 정상 ' + r.cnt.ok + ' · 주의/문제 ' + (r.cnt.warn + r.cnt.bad) + ' · 대기/해당없음 ' + (r.cnt.idle + r.cnt.wait)); r.rows.forEach(x => console.log('  ' + ({ ok: '✔', warn: '⚠', bad: '✖', idle: '·', wait: '⏳' }[x.st]) + ' ' + x.n + ' — ' + x.txt + (x.note ? ' (' + x.note + ')' : ''))); console.log(); continue; }
    console.log(A.report(r, k === 'ana' ? '분석점검' : '운영점검').split('\n\n위 점검 결과에서')[0]);
    console.log('  (정상 ' + r.sum.ok + ' · 참고 ' + r.sum.info + ')\n');
  }
})().catch(e => { console.error('점검 실패:', e && e.message || e); process.exit(2); });
