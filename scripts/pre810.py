#!/usr/bin/env python3
# ⓒ 2026 아르비스 개발자 · ARVIS. All rights reserved.
# NXT 프리마켓 08:10 가격 기록 — Gap Rise-Pre 후보(전날 15:10 기록분)의 '08:10 매도' 성적을 09:10 매도와 비교하기 위해.
# 네이버는 NXT 프리마켓 분봉을 주지 않으므로 08:10~08:30 사이에 basic API 의 overMarketPriceInfo 를 직접 기록한다.
# 사용: python3 pre810.py /tmp/pre810.json   (평일 08:10~08:49 에만 동작, 오늘 기록이 이미 있으면 바로 종료)
import json, sys, urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta

KST = timezone(timedelta(hours=9))
H = {"User-Agent": "Mozilla/5.0 (Linux; Android 13) Chrome/124 Mobile", "Referer": "https://m.stock.naver.com/"}
REPO = "cocok6666-ai/stock"


def get(u, t=10):
    return json.loads(urllib.request.urlopen(urllib.request.Request(u, headers=H), timeout=t).read())


def num(s):
    try:
        return float(str(s).replace(",", ""))
    except Exception:
        return None


def main(path):
    now = datetime.now(KST)
    today, hm = now.strftime("%Y-%m-%d"), now.strftime("%H:%M")
    if now.weekday() > 4 or not ("08:10" <= hm < "08:50"):
        return
    try:
        o = json.load(open(path))
    except Exception:
        o = {}
    days = o.get("days") or {}
    if days.get(today):
        return
    L = get("https://raw.githubusercontent.com/%s/main/gap_ledger.json" % REPO, 20)
    prev = [d for d in L.get("days", []) if d.get("d", "") < today]
    if not prev:
        return
    d = prev[-1]
    codes = []
    for c in [x[0] for x in d.get("cand", [])] + (d.get("on3") or []) + (d.get("picks") or []) + (d.get("picksB") or []):
        if c and c not in codes:
            codes.append(c)

    def one(c):
        try:
            b = get("https://m.stock.naver.com/api/stock/%s/basic" % c)
            m = b.get("overMarketPriceInfo") or {}
            if str(m.get("tradingSessionType", "")).upper() != "PRE_MARKET" or not str(m.get("localTradedAt", "")).startswith(today):
                return c, None
            p = num(m.get("overPrice"))
            return c, ([p, str(m.get("localTradedAt"))[11:16]] if p else None)
        except Exception:
            return c, None

    with ThreadPoolExecutor(8) as ex:
        got = {c: v for c, v in ex.map(one, codes) if v}
    if not got and hm < "08:30":
        return                                  # 아직 체결 전일 수 있으니 다음 분에 다시
    days[today] = {"base": d.get("d"), "at": hm, "px": got}
    o = {"days": {k: days[k] for k in sorted(days)[-30:]}, "updated": now.isoformat(timespec="seconds")}
    json.dump(o, open(path, "w"), ensure_ascii=False)
    print("NXT 08:10 기록", today, len(got), "/", len(codes))


if __name__ == "__main__":
    main(sys.argv[1])
