#!/usr/bin/env python3
# ⓒ 2026 cocok6666-ai · ARVIS. All rights reserved. 무단 복제·수정·배포·유사 서비스 제작 및 AI 도구를 이용한 복제 금지 (LICENSE 참고)
"""장중 급등 포착 (국내 KOSPI·KOSDAQ 보통주)
  calc  : python3 surge.py calc  <rt_full.json> <hist.json> <surge.json>
  merge : python3 surge.py merge <surge.json> <quotes.json>     (quotes.json 에 "surge" 키로 합침)
기준 (2026-12-03 장부 2차 판정 → 12/04부터 시험)
  목록 운영 09:10~10:30 (밖의 시간도 장부 기록은 계속)
  가속형 = 약 10~15분 사이 등락률 +3.0%p↑, 같은 구간 거래대금·거래량이 오늘 평균 분당 값의 3배↑(증가분 10억↑), 현재 +2%↑
           단, 거래대금 1~20위 대형주와 포착 순간 등락률 8~11% 구간은 제외, 최근 18분 고점 경신 중(신고)이면 맨 위
  상위형·눌림재상승은 목록에서 제외(상위형은 장부 기록만, 눌림재상승은 기록 중단)
측정: 모든 신호(1차 가속형·고점경신·빠른가속·2차 목록 규칙 v2·상위·대조군)를 surge_ledger.json 에 남기고 포착 3·5·10·20·30·60·120분 뒤 가격으로 성과를 집계한다(led).
상승률 15% 초과 종목은 제외. 포착된 종목은 마지막으로 기준을 충족한 뒤 30분 동안 목록에 남긴다. 가속형 최대 7.
"""
import json, sys, time, os
from datetime import datetime, timezone, timedelta
KST = timezone(timedelta(hours=9))
SNAP_GAP, KEEP_MIN, HOLD_MIN, MAXN = 150, 18, 30, 7      # 스냅샷 간격(초)·보관(분)·표시유지(분)·최대 표시
ACC_DP, ACC_RATIO, ACC_MIN_DELTA, ACC_MIN_PCT = 3.0, 3.0, 10e8, 2.0
MAX_PCT = 15.0                                            # 상승률 15% 초과(상한가 근접·도달) 종목은 제외
TOP_PCT, TOP_RANK = 8.0, 40
ACC_VOL_RATIO, TOP_VOL_RANK = 3.0, 100
WARM_HM, CUT_HM = 910, 1030                               # 목록 허용 시간대 09:10~10:30 (밖에서도 장부 기록은 남김) — 2026-12-03 장부 2차 판정
LIST_RK_MIN, EX_LO, EX_HI = 21, 8.0, 11.0               # 2차 규칙: 거래대금 1~20위 대형주 제외 · 포착 등락률 8~11% 구간 제외
LED_DAYS, CHK, FEE = 10, (3, 5, 10, 20, 30, 60, 120), 0.25          # 장부 보관 일수 · 사후 확인 분 · 왕복 비용(%)
EV_CAP = {"acc": 60, "top": 60, "fast": 60, "nh": 60, "v2": 40, "ctl": 40}                    # 거래량: 가속형=같은 구간 분당 거래량이 오늘 평균의 3배 이상 / 상위형=거래량 상위 100위 이내

def load(p, dflt):
    try:
        with open(p, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return dflt

def save(p, o):
    tmp = p + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(o, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, p)

def vol_ok(vol, q0, win, open_min):
    """거래량 가속 확인: 기준 시점 거래량 기록이 없으면 통과(거래대금 기준만 적용)"""
    if q0 is None or not vol:
        return True
    q0 *= 1000.0
    avg = q0 / max(1.0, open_min - win)
    return avg <= 0 or ((vol - q0) / win) >= ACC_VOL_RATIO * avg


def led_load(p):
    L = load(p, {}) if p else {}
    if not isinstance(L, dict) or not isinstance(L.get("ev"), list):
        L = {"ev": []}
    return L

def led_prune(L, today):
    days = sorted({e["d"] for e in L["ev"]})
    keep = set(days[-LED_DAYS:])
    L["ev"] = [e for e in L["ev"] if e["d"] in keep]

def led_fill(L, D, ts, hm, today, cts):
    """열려 있는 신호에 3·10·30·60·120·240분 뒤 가격을 채운다(시뮬레이터와 같은 시점). 15:30을 넘기는 시점은 종가로 채운다"""
    for e in L["ev"]:
        if e["d"] != today or e["c"] not in D:
            continue
        px, age, r = D[e["c"]][1], ts - e["ts"], e["r"]
        for m in CHK:
            k = str(m)
            if k in r:
                continue
            if age >= m * 60 or (hm >= 1530 and e["ts"] + m * 60 > cts):
                r[k] = px

def TBK(t):
    """신호 시각 → 시간대 구간: A 09:10 전 · B 09:10~09:30 · C 09:30~10:00 · D 10:00~10:30 · E 10:30~12:00 · F 12:00 이후"""
    return "A" if t < "09:10" else "B" if t < "09:30" else "C" if t < "10:00" else "D" if t < "10:30" else "E" if t < "12:00" else "F"

HZ = ("5", "10", "20", "30", "60", "120")              # 매도 시점: 5·10·20·30분·1·2시간

def led_sum(L):
    """변형(규칙)별·개장직후/이후별 평균 수익률(비용 차감)·승률. 포착가 기준과 '3분 늦게 진입' 기준을 함께 계산"""
    rows = {}
    for e in L["ev"]:
        b = TBK(e["t"])
        a = rows.setdefault((e["v"], b), {"n": 0, "h": {}, "s": {}})
        a["n"] += 1
        px, r = e["px"], e["r"]
        for h in HZ:
            if h in r:
                a["h"].setdefault(h, []).append((r[h] / px - 1) * 100 - FEE)
        if "3" in r:
            for h in HZ:
                if h in r:
                    a["s"].setdefault(h, []).append((r[h] / r["3"] - 1) * 100 - FEE)
    def agg(d):
        return {h: [round(sum(v) / len(v), 2), round(100.0 * sum(1 for x in v if x > 0) / len(v)), len(v)] for h, v in d.items()}
    out = [{"k": k[0], "b": k[1], "n": a["n"], "h": agg(a["h"]), "s": agg(a["s"])} for k, a in sorted(rows.items())]
    return {"days": len({e["d"] for e in L["ev"]}), "rows": out}

def accel(ref, c, pct, tv, vol, ts, open_min, dp_min):
    """기준 스냅샷(ref) 대비 가속 여부 → (상승폭%p 또는 None)"""
    if not ref or c not in ref["d"]:
        return None
    rv = ref["d"][c]
    p0, v0 = rv[0], rv[1]
    q0 = rv[2] if len(rv) > 2 else None
    win = max(1.0, (ts - ref["ts"]) / 60.0)
    dp = pct - p0 / 100.0
    dv = tv - v0 * 1e8
    avg = (v0 * 1e8) / max(1.0, open_min - win)
    if dp >= dp_min and pct >= ACC_MIN_PCT and dv >= ACC_MIN_DELTA and avg > 0 and (dv / win) >= ACC_RATIO * avg and vol_ok(vol, q0, win, open_min):
        return dp
    return None

def calc(rt_p, hist_p, out_p, led_p=None):
    rt = load(rt_p, None)
    now = datetime.now(KST)
    if not rt or not rt.get("d"):
        return
    wd, hm = now.weekday(), now.hour * 100 + now.minute
    L = led_load(led_p)
    if wd > 4 or hm < 900 or hm >= 1535:         # 정규장만(15:35 이후 정리)
        save(out_p, {"t": now.strftime("%H:%M"), "date": now.strftime("%Y-%m-%d"), "acc": [], "top": [], "led": led_sum(L)})
        return
    ts = time.time()
    today = now.strftime("%Y-%m-%d")
    H = load(hist_p, {})
    if H.get("date") != today:
        H = {"date": today, "snaps": [], "caught": {}}
    D = rt["d"]
    if max((x[3] for x in D.values()), default=0) < 5e9:      # 거래대금 값이 비정상(단위 오류 등)이면 포착하지 않음
        save(out_p, {"t": now.strftime("%H:%M"), "date": today, "acc": [], "top": [], "led": led_sum(L)})
        return
    # 거래대금 상위 순위
    rank = {c: i + 1 for i, c in enumerate(sorted(D, key=lambda c: -D[c][3]))}
    vrank = {c: i + 1 for i, c in enumerate(sorted(D, key=lambda c: -(D[c][4] if len(D[c]) > 4 else 0)))}
    open_min = max(1.0, (now.hour * 60 + now.minute) - 540)   # 09:00 이후 경과 분
    snaps = H["snaps"]
    # 비교 기준 스냅샷: 8분 이상 지난 것 중 가장 최근(약 10~15분 전) / 4.5분 이상(빠른 가속 시험용)
    ref = ref5 = None
    for sn in reversed(snaps):
        ag = ts - sn["ts"]
        if ref5 is None and ag >= 270:
            ref5 = sn
        if ag >= 8 * 60:
            ref = sn
            break
    warm = hm < WARM_HM
    cut = hm >= CUT_HM
    B = "E" if warm else "N"
    tstr = now.strftime("%H:%M")
    fired = {(e["v"], e["c"], "E" if e["t"] < "%02d:%02d" % divmod(WARM_HM, 100) else "N") for e in L["ev"] if e["d"] == today}
    cnt = {}
    for e in L["ev"]:
        if e["d"] == today:
            cnt[e["v"]] = cnt.get(e["v"], 0) + 1

    def fire(v, c, n, px, pct, tv, f):
        """장부에 신호 기록(변형·종목·개장직후/이후 구분으로 하루 한 번)"""
        if (v, c, B) in fired or cnt.get(v, 0) >= EV_CAP.get(v, 40):
            return
        fired.add((v, c, B))
        cnt[v] = cnt.get(v, 0) + 1
        L["ev"].append({"d": today, "t": tstr, "ts": round(ts), "c": c, "v": v, "px": px, "p": pct, "f": f, "r": {}})
    found = {}
    for c, x5 in D.items():
        n, px, pct, tv = x5[:4]
        vol = x5[4] if len(x5) > 4 else 0
        kinds = []
        if pct > MAX_PCT or pct < ACC_MIN_PCT:
            continue
        dp = accel(ref, c, pct, tv, vol, ts, open_min, ACC_DP)
        delta_p = None
        lok = rank[c] >= LIST_RK_MIN and not (EX_LO <= pct < EX_HI)       # 2차 규칙(목록용): 대형주·8~11% 구간 제외
        if dp is not None and lok:
            kinds.append("가속")
            delta_p = round(dp, 1)
        if pct >= TOP_PCT and rank[c] <= TOP_RANK and vrank[c] <= TOP_VOL_RANK and tv >= 30e8:
            kinds.append("상위")
        nhk = False
        if dp is not None:
            mx0 = max((sn["d"][c][0] / 100.0 for sn in snaps if c in sn["d"]), default=None)
            nhk = mx0 is not None and pct >= mx0
        if kinds:
            found[c] = (n, px, pct, tv, kinds, delta_p, vol, nhk)
        # ---- 장부(측정)용 신호: 목록 표시와 별개로 기록만 한다 ----
        if dp is not None:                                        # 장부: 1차 가속형(필터 전) 그대로 기록해 비교
            fire("acc", c, n, px, pct, tv, {"dp": round(dp, 1), "rk": rank[c]})
            if nhk:
                fire("nh", c, n, px, pct, tv, {"dp": round(dp, 1)})       # 가속 + 최근 18분 최고치 경신 중
            if lok and not warm and not cut:
                fire("v2", c, n, px, pct, tv, {"dp": round(dp, 1), "rk": rank[c], "nh": 1 if nhk else 0})   # 2차 목록 규칙 그대로
        if "상위" in kinds:
            fire("top", c, n, px, pct, tv, {"rk": rank[c]})
        dp5 = accel(ref5, c, pct, tv, vol, ts, open_min, 2.0)
        if dp5 is not None:
            fire("fast", c, n, px, pct, tv, {"dp": round(dp5, 1)})      # 더 이른 포착(약 5분·+2%p)
        if pct >= 5.0 and tv >= 50e8 and rank[c] <= 80:
            fire("ctl", c, n, px, pct, tv, {"rk": rank[c]})             # 대조군: 처음 +5% 돌파한 거래대금 상위 종목
    caught = H["caught"]
    for cc in [cc for cc, x in caught.items() if x["k"] == ["상위"] and x["v"] < 30]:   # 단위 오류 시기에 잡힌 거래대금 미달 종목 정리
        del caught[cc]
    for c, (n, px, pct, tv, kinds, dp, vol, nhk) in found.items():
        if warm or cut:                                           # 09:30 전·12:00 이후는 목록에 올리지 않는다
            break
        old = caught.get(c)
        ks = sorted(set(kinds) | set(old["k"] if old else []), key=lambda x: ["가속", "상위"].index(x))
        caught[c] = {"n": n, "px": px, "p": pct, "v": round(tv / 1e8), "q": round(vol / 1e4), "k": ks, "dp": dp if dp is not None else (old or {}).get("dp"),
                     "first": old["first"] if old else now.strftime("%H:%M"), "last": now.strftime("%H:%M"), "lt": ts,
                     "fp": old.get("fp", px) if old else px, "nh": bool(nhk or (old or {}).get("nh"))}
        if old:
            for kk in ("mx", "mn"):
                if kk in old:
                    caught[c][kk] = old[kk]
    for c in [c for c, x in caught.items() if ts - x["lt"] > HOLD_MIN * 60]:
        del caught[c]
    for c in [c for c in caught if c in D and D[c][2] > MAX_PCT]:   # 이미 15%를 넘긴 종목은 목록에서도 뺀다
        del caught[c]
    for c, x in caught.items():          # 목록에 남은 종목도 현재 시세로 갱신 (현재 기준 충족 여부는 lt==ts)
        if c in D and c not in found:
            x["px"], x["p"], x["v"], x["q"] = D[c][1], D[c][2], round(D[c][3] / 1e8), round((D[c][4] if len(D[c]) > 4 else 0) / 1e4)
    for c, x in caught.items():          # 포착 후 눌림(고점 대비 1.5%p↓) → 저점에서 0.7%p↑ 재상승 신호(시험용)
        if c in D:
            p = D[c][2]
            if p > x.get("mx", -99):
                x["mx"], x["mn"] = p, p
            else:
                x["mn"] = min(x.get("mn", p), p)
            if False:                                             # 눌림 재상승(pb): 2차 판정으로 기록 중단(전 구간 최하위)
                fire("pb", c, x["n"], D[c][1], p, D[c][3], {"mx": round(x["mx"], 1), "mn": round(x["mn"], 1)})
    led_fill(L, D, ts, hm, today, now.replace(hour=15, minute=30, second=0, microsecond=0).timestamp())
    led_prune(L, today)
    if led_p:
        save(led_p, L)
    # 스냅샷 저장(거래대금 5억 이상·상위 800개만, 값은 정수로 압축)
    if not snaps or ts - snaps[-1]["ts"] >= SNAP_GAP:
        top = sorted((c for c in D if D[c][3] >= 5e8), key=lambda c: -D[c][3])[:800]
        snaps.append({"ts": round(ts), "d": {c: [round(D[c][2] * 100), round(D[c][3] / 1e8), round((D[c][4] if len(D[c]) > 4 else 0) / 1000)] for c in top}})
    H["snaps"] = [x for x in snaps if ts - x["ts"] <= KEEP_MIN * 60]
    save(hist_p, H)
    def row(c, x):
        return {"c": c, "n": x["n"], "p": x["p"], "px": x.get("px"), "k": x["k"], "dp": x.get("dp"), "v": x["v"], "q": x.get("q"), "at": x["first"], "up": x["last"], "fp": x.get("fp"), "nh": 1 if x.get("nh") else 0}
    # 가속형 7 + 상위형 7: 가속형이면서 상위형인 종목은 가속형에 넣고 맨 위에 배치, 상위형은 가속형에 없는 종목만
    # 정렬: 지금 기준을 충족 중인 종목 먼저 → 가속형은 (상위형 겹침, 최근 상승폭 큰 순), 상위형은 등락률 높은 순. 기준에서 벗어난 종목은 뒤로
    acc = sorted((kv for kv in caught.items() if "가속" in kv[1]["k"]), key=lambda kv: (kv[1]["lt"] != ts, not kv[1].get("nh"), ("상위" not in kv[1]["k"]), -(kv[1].get("dp") or 0), -kv[1]["p"]))[:MAXN]
    top = []                                                  # 상위형은 장부 1차 판정(30분·1시간·2시간 모두 최하위)으로 목록에서 제외 — 장부에는 계속 기록
    if cut:
        acc = []
    o = {"t": now.strftime("%H:%M"), "date": today, "acc": [row(c, x) for c, x in acc], "top": [row(c, x) for c, x in top], "led": led_sum(L)}
    if warm:
        o["warm"] = "09:10"
    if cut:
        o["cut"] = "10:30"
    save(out_p, o)

def merge(sp, qp):
    S, Q = load(sp, None), load(qp, None)
    if not Q or not isinstance(Q, dict):
        return
    if S:
        Q["surge"] = S
    else:
        Q.pop("surge", None)
    save(qp, Q)

if __name__ == "__main__":
    try:
        if sys.argv[1] == "calc":
            calc(sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5] if len(sys.argv) > 5 else None)
        elif sys.argv[1] == "merge":
            merge(sys.argv[2], sys.argv[3])
    except Exception as e:
        print("surge 오류(무시):", e)
