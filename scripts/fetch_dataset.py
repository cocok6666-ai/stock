#!/usr/bin/env python3
"""연구용 원자료 수집(KRX 정규장 일봉 · 외국인 소진율 · 지수 · 미국 지수). 분석 개선 연구에만 사용(앱 미사용)."""
import json, re, sys, gzip, urllib.request, concurrent.futures as cf, time
H = {'User-Agent': 'Mozilla/5.0'}
def get(u, tries=3):
    for i in range(tries):
        try:
            return urllib.request.urlopen(urllib.request.Request(u, headers=H), timeout=30).read().decode('utf-8', 'ignore')
        except Exception as e:
            err = e; time.sleep(1 + i)
    return None
ROW = re.compile(r'\["(\d{8})",\s*([\d.]+),\s*([\d.]+),\s*([\d.]+),\s*([\d.]+),\s*(\d+),\s*([\d.]+)')
def sise(sym, start='20240101'):
    t = get(f'https://api.finance.naver.com/siseJson.naver?symbol={sym}&requestType=1&startTime={start}&endTime=20261231&timeframe=day')
    return ROW.findall(t) if t else []
stocks = json.load(open('stocks.json'))['kr']
uni = [x for x in stocks if x[2] in ('P', 'D') and (x[4] or 0) >= 5 and not re.search('스팩|SPAC', x[1], re.I)]
print('universe', len(uni))
def one(x):
    r = sise(x[0])
    ind = ''
    t = get(f'https://m.stock.naver.com/api/stock/{x[0]}/integration')
    try: ind = str(json.loads(t).get('industryCode', ''))
    except Exception: pass
    return x, r, ind
out = gzip.open('/tmp/kr.csv.gz', 'wt')
out.write('code,name,mk,ind,date,o,h,l,c,v,frg\n')
n = 0
with cf.ThreadPoolExecutor(10) as ex:
    for x, r, ind in ex.map(one, uni):
        for d, o, h, l, c, v, f in r:
            out.write(f'{x[0]},{x[1].replace(",", " ")},{x[2]},{ind},{d},{o},{h},{l},{c},{v},{f}\n')
        n += bool(r)
out.close(); print('ok stocks', n)
idx = gzip.open('/tmp/idx.csv.gz', 'wt'); idx.write('sym,date,o,h,l,c\n')
for s in ('KOSPI', 'KOSDAQ', 'KPI200'):
    for d, o, h, l, c, v, f in sise(s): idx.write(f'{s},{d},{o},{h},{l},{c}\n')
for s in ('.SOX', '.IXIC', '.INX', '.DJI'):
    for p in range(1, 14):
        t = get(f'https://api.stock.naver.com/index/{s}/price?pageSize=60&page={p}')
        if not t: break
        try: j = json.loads(t)
        except Exception: break
        if not j: break
        for x in j:
            g = lambda k: str(x.get(k, '')).replace(',', '')
            idx.write(f"{s},{x['localTradedAt'][:10].replace('-', '')},{g('openPrice')},{g('highPrice')},{g('lowPrice')},{g('closePrice')}\n")
idx.close(); print('idx done')
