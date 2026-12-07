import json, urllib.request
H = {"User-Agent": "Mozilla/5.0", "Referer": "https://m.stock.naver.com/"}
def g(u):
    try:
        return json.loads(urllib.request.urlopen(urllib.request.Request(u, headers=H), timeout=12).read())
    except Exception as e:
        return "ERR %s" % e
for c in ("005930", "000660"):
    m = g(f"https://api.stock.naver.com/chart/domestic/item/{c}/minute?startDateTime=202612080758&endDateTime=202612080803")
    print(c, "minute", json.dumps(m, ensure_ascii=False)[:600])
    b = g(f"https://m.stock.naver.com/api/stock/{c}/basic")
    print(c, "basic nxt", json.dumps({k: b.get(k) for k in ("isNxtTradable", "nxtTradeStatus", "tradeStopType")} if isinstance(b, dict) else b, ensure_ascii=False), json.dumps((b or {}).get("overMarketPriceInfo"), ensure_ascii=False)[:500] if isinstance(b, dict) else "")
    print(c, "keys", list(b.keys())[:60] if isinstance(b, dict) else "")
for c in ("005930",):
    for u in [f"https://api.stock.naver.com/chart/domestic/item/{c}/minute?startDateTime=202612080758&endDateTime=202612080803&exchangeType=NXT",
              f"https://api.stock.naver.com/chart/domestic/item/{c}/minute?startDateTime=202612080758&endDateTime=202612080803&marketType=NXT"]:
        print(u[-20:], json.dumps(g(u), ensure_ascii=False)[:400])
