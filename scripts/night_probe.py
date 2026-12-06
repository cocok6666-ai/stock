import runpy,sys,json,re,urllib.request
sys.argv=['x']
src=open('scripts/fetch_night.py').read().split('QUERIES =')[0]
src=src.replace('if cur.get("closed") == closed.isoformat() and (cur.get("pct") or cur.get("close")):\n    print("이미 기록됨", cur); sys.exit(0)','')
g={};exec(src,g)
print('closed',g['closed'])
for f in ('from_prekospi','from_chartlog','from_tradingview'):
    print(f,'=>',g[f]())
t=g['page_text']("https://www.prekospi.com/kospi200-night")
i=t.find('마지막 야간 기록');print('PK ctx:',t[max(0,i-300):i+500])
t=g['page_text']("https://chartlog.net/stats/market-index/kospi-night-futures/")
i=t.find('마감가');print('CL ctx:',t[max(0,i-300):i+400])
