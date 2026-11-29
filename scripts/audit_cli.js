#!/usr/bin/env node
/* 관리 센터 점검을 명령줄에서 실행 (수정실행 작업·개발용). 사용: node scripts/audit_cli.js [ana|ops|all] [--json]
   저장소 루트에서 실행해야 한다(stats.json 등을 현재 폴더에서 읽는다). 네이버 수집 경로 점검은 Worker가 필요해 건너뛴다. */
const path = require('path');
const A = require(path.join(__dirname, '..', 'admin-audit.js')).AdminAudit;
(async () => {
  const kind = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'all', asJson = process.argv.includes('--json');
  const out = {};
  if (kind === 'ana' || kind === 'all') out.ana = await A.auditAnalysis({});
  if (kind === 'ops' || kind === 'all') out.ops = await A.auditOps({ noProbe: true });
  if (asJson) { console.log(JSON.stringify(out, null, 1)); return; }
  for (const k of Object.keys(out)) {
    const r = out[k];
    console.log(A.report(r, k === 'ana' ? '분석점검' : '운영점검').split('\n\n위 점검 결과에서')[0]);
    console.log('  (정상 ' + r.sum.ok + ' · 참고 ' + r.sum.info + ')\n');
  }
})().catch(e => { console.error('점검 실패:', e && e.message || e); process.exit(2); });
