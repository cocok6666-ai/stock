#!/usr/bin/env python3
# ⓒ 2026 아르비스 개발자 · ARVIS. All rights reserved.
# NXT 프리마켓 08:05·08:10 가격 기록 — Gap Rise-Pre 후보(전날 15:10 기록분)의 '08:10 매도' 성적을 09:10 매도와 비교하기 위해.
# 네이버는 NXT 프리마켓 분봉을 주지 않으므로 08:10~08:30 사이에 basic API 의 overMarketPriceInfo 를 직접 기록한다.
# 사용: python3 pre810.py /tmp/pre810.json   (평일 08:05~08:49 동작: 08:05 이후 첫 기록은 px5, 08:10 이후 첫 기록은 px. 둘 다 있으면 바로 종료)
# 시가(08:00·09:00) 정각 매도는 현실적으로 어려워 '05분' 매도 시점을 함께 기록(12/08)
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
    if now.weekday() > 4 or not ("08:05" <= hm < "08:50"):
        return
    try:
        o = json.load(open(path))
    except Exception:
        o = {}
    days = o.get("days") or {}
    cur = days.get(today) or {}
    slot = "px" if hm >= "08:10" else "px5"
    if cur.get(slot) is not None:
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
    # Overnight 별 3개 이상(시뮬레이터에서 직접 고를 수 있는 종목)도 함께
    try:
        S = get("https://raw.githubusercontent.com/%s/main/stats.json" % REPO, 20)
        for r in (S.get("kr") or []):
            if r[3] is not None and r[3] >= 3 and r[0] not in codes:
                codes.append(r[0])
    except Exception:
        pass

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
    cur.update({"base": d.get("d"), slot: got, ("at" if slot == "px" else "at5"): hm})
    if slot == "px" and cur.get("px5") is None:
        cur["px5"] = {}                         # 08:05 회차를 놓쳤으면 빈 값(정산은 대체값 사용)
    days[today] = cur
    o = {"days": {k: days[k] for k in sorted(days)[-30:]}, "updated": now.isoformat(timespec="seconds")}
    json.dump(o, open(path, "w"), ensure_ascii=False)
    print("NXT 08:10 기록", today, len(got), "/", len(codes))


if __name__ == "__main__":
    main(sys.argv[1])
