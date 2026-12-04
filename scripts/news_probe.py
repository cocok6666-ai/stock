import urllib.request,json,re
H={'User-Agent':'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36','Referer':'https://m.stock.naver.com/'}
U=['https://m.stock.naver.com/front-api/news/category?category=mainnews&pageSize=5&page=1',
'https://m.stock.naver.com/api/news/list?category=mainnews&pageSize=5&page=1',
'https://m.stock.naver.com/front-api/news/category?category=ranknews&pageSize=5&page=1',
'https://finance.naver.com/news/mainnews.naver',
'https://finance.naver.com/news/news_list.naver?mode=LSS2D&section_id=101&section_id2=258',
'https://m.stock.naver.com/front-api/news/list?category=mainnews&pageSize=5&page=1']
for u in U:
  try:
    r=urllib.request.urlopen(urllib.request.Request(u,headers=H),timeout=15);b=r.read()
    ct=r.headers.get('content-type','');enc='euc-kr' if 'euc-kr' in ct.lower() else 'utf-8'
    t=b.decode(enc,'replace')
    print('==',u,r.status,ct,len(b));print(t[:1500].replace('\n',' '))
  except Exception as e:print('==',u,'ERR',e)
