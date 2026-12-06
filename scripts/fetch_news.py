#!/usr/bin/env python3
# ⓒ 2026 cocok6666-ai · ARVIS. All rights reserved. 무단 복제·수정·배포·유사 서비스 제작 및 AI 도구를 이용한 복제 금지 (LICENSE 참고)
"""증시 뉴스 수집: 네이버 증권 주요뉴스(+속보)를 받아 그날 목록에 누적한다.
사용: fetch_news.py <news.json 경로>   (기존 파일이 있으면 이어 붙임, 최근 2일치만 보관)"""
import json, sys, time, urllib.request, datetime
OUT = sys.argv[1] if len(sys.argv) > 1 else 'news.json'
H = {'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36',
     'Referer': 'https://m.stock.naver.com/'}
KST = datetime.timezone(datetime.timedelta(hours=9))
def get(cat, n=40):
    u = f'https://m.stock.naver.com/front-api/news/category?category={cat}&pageSize={n}&page=1'
    r = urllib.request.urlopen(urllib.request.Request(u, headers=H), timeout=15)
    j = json.loads(r.read().decode('utf-8'))
    return j.get('result') or []
try:
    old = json.load(open(OUT))
except Exception:
    old = {}
items = {x['id']: x for x in old.get('items', []) if x.get('id')}
got = 0
for cat, tag in (('mainnews', '주요'), ('flashnews', '속보')):
    try:
        for a in get(cat):
            oid, aid, dt = str(a.get('officeId') or ''), str(a.get('articleId') or ''), str(a.get('datetime') or '')
            t = (a.get('titleFull') or a.get('title') or '').strip()
            if not (oid and aid and len(dt) >= 12 and t):
                continue
            k = oid + '-' + aid
            if k in items:
                if tag == '주요':
                    items[k]['k'] = '주요'
                continue
            items[k] = {'id': k, 't': t, 's': a.get('officeName') or '', 'dt': dt[:12], 'k': tag,
                        'u': f'https://n.news.naver.com/mnews/article/{oid}/{aid}'}
            got += 1
    except Exception as e:
        print('news', cat, 'ERR', e, file=sys.stderr)
now = datetime.datetime.now(KST)
cut = (now - datetime.timedelta(days=2)).strftime('%Y%m%d%H%M')
L = sorted([x for x in items.values() if x['dt'] >= cut], key=lambda x: x['dt'], reverse=True)[:400]
if not L:
    sys.exit(1)
json.dump({'at': now.strftime('%Y-%m-%d %H:%M'), 'items': L}, open(OUT, 'w'), ensure_ascii=False, separators=(',', ':'))
print('news', len(L), 'new', got)
