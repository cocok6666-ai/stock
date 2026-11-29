import json, sys, urllib.request, time
H={'User-Agent':'Mozilla/5.0'}
def get(u):
    try:
        r=urllib.request.urlopen(urllib.request.Request(u,headers=H),timeout=20); b=r.read()
        return r.status,b
    except Exception as e:
        return str(e)[:80],b''
def keys(j,d=0):
    if isinstance(j,dict): return {k:(keys(v,d+1) if d<1 else type(v).__name__) for k,v in list(j.items())[:60]}
    if isinstance(j,list): return ['list',len(j), keys(j[0],d+1) if j else None]
    return type(j).__name__
for u in open('scripts/probe_urls.txt').read().split():
    st,b=get(u); print('\n=== ',u,'->',st,len(b))
    try:
        j=json.loads(b.decode('utf-8','ignore'))
        print('KEYS',json.dumps(keys(j),ensure_ascii=False)[:1500])
        print('SAMPLE',json.dumps(j,ensure_ascii=False)[:900])
    except Exception:
        print('RAW',b[:500].decode('euc-kr','ignore'))
