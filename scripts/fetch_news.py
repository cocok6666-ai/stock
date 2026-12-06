#!/usr/bin/env python3
# ⓒ 2026 아르비스 개발자 · ARVIS. All rights reserved. 무단 복제·수정·배포·유사 서비스 제작 및 AI 도구를 이용한 복제 금지 (LICENSE 참고)
"""증시 뉴스 수집: 네이버 증권 주요뉴스(+속보)를 받아 그날 목록에 누적한다.
사용: fetch_news.py <news.json 경로>   (기존 파일이 있으면 이어 붙임, 최근 2일치만 보관)"""
import json, sys, time, urllib.request, urllib.error, datetime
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
seen, oldest = set(), {}   # 이번 목록에 있는 기사 / 분류별 가장 오래된 시각
for cat, tag in (('mainnews', '주요'), ('flashnews', '속보')):
    try:
        for a in get(cat):
            oid, aid, dt = str(a.get('officeId') or ''), str(a.get('articleId') or ''), str(a.get('datetime') or '')
            t = (a.get('titleFull') or a.get('title') or '').strip()
            if not (oid and aid and len(dt) >= 12 and t):
                continue
            k = oid + '-' + aid
            seen.add(k); oldest[tag] = min(oldest.get(tag, '999999999999'), dt[:12])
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
# ---- 삭제·내려간 기사 걸러내기 ----
# ① 네이버 목록 범위(가장 오래된 기사 시각 이후)에 있어야 할 기사가 목록에서 빠졌으면 언론사가 내린 것
for k, x in list(items.items()):
    o = oldest.get(x.get('k'))
    if o and x['dt'] > o and k not in seen and x['dt'] >= (now - datetime.timedelta(hours=6)).strftime('%Y%m%d%H%M'):
        print('목록에서 빠진 기사 제외:', x['dt'], x['t'][:40]); items.pop(k)
# ② 최신 기사는 원문을 직접 열어 '삭제된 기사' 안내면 제외(최근 3시간·최대 25건)
DEL = ('삭제된 기사', '기사가 삭제', '삭제되었습니다', '존재하지 않는 기사', '페이지를 찾을 수 없')
recent = sorted([x for x in items.values() if x['dt'] >= (now - datetime.timedelta(hours=3)).strftime('%Y%m%d%H%M')], key=lambda x: x['dt'], reverse=True)[:25]
for x in recent:
    try:
        r = urllib.request.urlopen(urllib.request.Request(x['u'], headers=H), timeout=8)
        b = r.read(120000).decode('utf-8', 'ignore')
        if any(m in b for m in DEL) and 'id="dic_area"' not in b:
            print('삭제된 기사 제외:', x['dt'], x['t'][:40]); items.pop(x['id'], None)
    except urllib.error.HTTPError as e:
        if e.code in (404, 410):
            print('없는 기사 제외(%d):' % e.code, x['t'][:40]); items.pop(x['id'], None)
    except Exception:
        pass
cut = (now - datetime.timedelta(days=2)).strftime('%Y%m%d%H%M')
L = sorted([x for x in items.values() if x['dt'] >= cut], key=lambda x: x['dt'], reverse=True)[:400]
if not L:
    sys.exit(1)
json.dump({'at': now.strftime('%Y-%m-%d %H:%M'), 'items': L}, open(OUT, 'w'), ensure_ascii=False, separators=(',', ':'))
print('news', len(L), 'new', got)
