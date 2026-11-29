import json, urllib.request, statistics as st, concurrent.futures as cf
H={'User-Agent':'Mozilla/5.0'}
def get(u):
    try: return json.loads(urllib.request.urlopen(urllib.request.Request(u,headers=H),timeout=30).read())
    except Exception as e: return None
codes=[x[0] for x in json.load(open('stocks.json'))['kr'] if x[2] in('P','D') and (x[4] or 0)>=5][:400:8]
print('codes',len(codes))
days=['20261124','20261125','20261126','20261127','20261120','20261119']
def one(c):
    out=[]
    for dy in days:
        j=get(f'https://api.stock.naver.com/chart/domestic/item/{c}/minute?startDateTime={dy}0900&endDateTime={dy}1600')
        if not j or len(j)<50: continue
        bars=[(b['localDateTime'][8:12],b['currentPrice'],b['highPrice'],b['lowPrice'],b['accumulatedTradingVolume']) for b in j]
        tot=sum(b[4] for b in bars)
        if tot<=0: continue
        def upto(t): return sum(b[4] for b in bars if b[0]<=t)/tot
        p1510=[b for b in bars if b[0]<='1510'][-1][1]; close=bars[-1][1]
        out.append((upto('1500'),upto('1510'),upto('1520'),upto('1529'),(close/p1510-1)*100,bars[-1][0],len(bars)))
    return out
rows=[r for o in cf.ThreadPoolExecutor(8).map(one,codes) for r in o]
print('obs',len(rows)); 
q=lambda a,p: sorted(a)[int(len(a)*p)]
for i,nm in enumerate(['<=15:00','<=15:10','<=15:20','<=15:29']):
    a=[r[i] for r in rows]; print(nm,'median',round(st.median(a),3),'p10',round(q(a,.1),3),'p90',round(q(a,.9),3))
a=[abs(r[4]) for r in rows]; print('|close/15:10-1| median',round(st.median(a),3),'p75',round(q(a,.75),3),'p90',round(q(a,.9),3))
print('last bar times',sorted(set(r[5] for r in rows))[:10], 'bars',sorted(set(r[6] for r in rows))[:5])
