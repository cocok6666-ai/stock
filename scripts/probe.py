import json, sys, urllib.request, re
H={'User-Agent':'Mozilla/5.0'}
for u in open('scripts/probe_urls.txt').read().split():
    try:
        r=urllib.request.urlopen(urllib.request.Request(u,headers=H),timeout=30); b=r.read(); st=r.status
    except Exception as e:
        print('\n===',u[:120],'->',str(e)[:60]); continue
    t=b.decode('utf-8','ignore'); print('\n===',u[:120],'->',st,len(b))
    if 'siseJson' in u:
        rows=re.findall(r'\["(\d{8})",\s*([\d.]+),\s*([\d.]+),\s*([\d.]+),\s*([\d.]+),\s*(\d+)',t); print('rows',len(rows),rows[:2],rows[-2:]); continue
    try:
        j=json.loads(t)
        if isinstance(j,list): print('list',len(j),json.dumps(j[0],ensure_ascii=False)[:200],'|',json.dumps(j[-1],ensure_ascii=False)[:200])
        elif 'result' in j:
            d=j['result']['areas'][0]['datas']; print('datas',len(d))
        else: print(json.dumps(j,ensure_ascii=False)[:300])
    except Exception: print(t[:200])
