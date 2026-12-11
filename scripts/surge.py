#!/usr/bin/env python3
# ⓒ 2026 아르비스 개발자 · ARVIS. All rights reserved. 무단 복제·수정·배포·유사 서비스 제작 및 AI 도구를 이용한 복제 금지 (LICENSE 참고)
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
EV_CAP = {"acc": 60, "top": 60, "fast": 60, "nh": 60, "v2": 40, "ctl": 40, "evo": 40, "v3": 40, "v4": 40}                    # 거래량: 가속형=같은 구간 분당 거래량이 오늘 평균의 3배 이상 / 상위형=거래량 상위 100위 이내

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
    # 추적점수: 변형별 [평균, 100점 비율, 선정제외 비율, 건수] · 날짜별 목록 신호(evo, 없으면 v2) 평균 추이
    SC, TR = {}, {}
    for e in L["ev"]:
        sc = tscore(e)
        if sc is None:
            continue
        SC.setdefault(e["v"], []).append(sc)
        TR.setdefault(e["d"], {}).setdefault(e["v"], []).append(sc)
    def sg(a):
        return [round(sum(a) / len(a), 1), round(100.0 * sum(1 for x in a if x >= 100) / len(a)), round(100.0 * sum(1 for x in a if x == 0) / len(a)), len(a)]
    sc = {k: sg(a) for k, a in SC.items()}
    tr = []
    for d in sorted(TR):
        m = TR[d]
        lk = "v3" if m.get("v3") else "evo" if m.get("evo") else "v2" if m.get("v2") else None
        tr.append({"d": d, "l": sg(m[lk]) if lk else None, "lk": lk, "a": sg(m["acc"]) if m.get("acc") else None})
    E = L.get("evo") or {}
    return {"days": len({e["d"] for e in L["ev"]}), "rows": out, "sc": sc, "tr": tr,
            "evo": {"gen": E.get("gen", 0), "rule": E.get("rule") or DEF_RULE, "hist": (E.get("hist") or [])[-10:], "note": E.get("note", "")}}

# ---- 추적점수(100점): 앱 CHASER와 같은 공식. 목표 = 포착 후 추적하면 100점(모든 구간 + 유지) ----
#   한 번이라도 + → 30 · + 구간 비율 → 40 · 최장 연속 + 비율 → 30 / 정산 2구간 이상 전부 − → 0(선정제외)
def tscore(e):
    """추적점수(12/10 상향): 급등 추격은 +3% 이상을 기대하는 매매 → 작은 +는 높은 점수를 주지 않는다.
    수익률은 수수료 0.25% 차감. 최고 수익 +3% 도달 → 30점(비례) / 구간별 수익 +3% 기준 비례 평균 → 40점 /
    +1% 이상 최장 연속 구간 비율 → 30점. 정산 2구간 이상이 모두 0 이하면 0점(선정제외)"""
    v = [(e["r"][h] / e["px"] - 1) * 100 - FEE for h in HZ if h in e["r"]]
    k = len(v)
    if k < 2:
        return None
    if all(x <= 0 for x in v):
        return 0
    cl = lambda x: max(0.0, min(1.0, x / 3.0))
    run = best = 0
    for x in v:
        run = run + 1 if x >= 1.0 else 0
        best = max(best, run)
    return round(30 * cl(max(v)) + 40.0 * sum(cl(x) for x in v) / k + 30.0 * best / k)

# ---- 진화 규칙: 장중 마감 뒤 하루 한 번, 장부(최근 10일 가속형 신호)로 '추적점수 평균'이 가장 높은 목록 조건을 다시 찾는다 ----
DEF_RULE = {"t0": "09:10", "t1": "10:30", "dp": 3.0, "rk0": LIST_RK_MIN, "rk1": 9999, "lo": ACC_MIN_PCT, "hi": MAX_PCT, "ex": 1, "nh": 0}
def rule_ok(R, t, dp, rk, pct, nh):
    return (R["t0"] <= t < R["t1"] and dp >= R["dp"] and R["rk0"] <= rk <= R["rk1"] and R["lo"] <= pct <= R["hi"]
            and not (R.get("ex") and EX_LO <= pct < EX_HI) and (nh or not R.get("nh")))

def tune(led_p):
    L = led_load(led_p)
    now = datetime.now(KST)
    today = now.strftime("%Y-%m-%d")
    if now.weekday() > 4 or now.hour * 100 + now.minute < 1535 or (L.get("evo") or {}).get("d") == today:
        return
    nhs = {(e["d"], e["c"]) for e in L["ev"] if e["v"] == "nh"}
    pool = []
    seen = set()
    for e in L["ev"]:
        if e["v"] != "acc" or (e["d"], e["c"]) in seen:
            continue
        sc = tscore(e)
        if sc is None or sum(1 for h in HZ if h in e["r"]) < 5:
            continue
        seen.add((e["d"], e["c"]))
        f = e.get("f") or {}
        pool.append((e["t"], f.get("dp", 3.0), f.get("rk", 999), e["p"], 1 if (f.get("nh") or (e["d"], e["c"]) in nhs) else 0, sc, e["d"]))
    E = L.setdefault("evo", {"gen": 0, "rule": dict(DEF_RULE), "hist": []})
    E["d"] = today
    if len(pool) < 15:
        E["note"] = "표본 %d건 — 15건 이상 쌓이면 학습" % len(pool)
        save(led_p, L)
        return
    base = sum(x[5] for x in pool) / len(pool)
    M = 8.0                                   # 표본이 적은 조건은 전체 평균 쪽으로 당겨서 평가(우연히 높은 소표본 방지)
    def ev(R):
        a = [x[5] for x in pool if rule_ok(R, x[0], x[1], x[2], x[3], x[4])]
        n = len(a)
        if n < 10 or len({x[6] for x in pool if rule_ok(R, x[0], x[1], x[2], x[3], x[4])}) < 2:
            return None
        return ((sum(a) + base * M) / (n + M), n, sum(a) / n, 100.0 * sum(1 for s in a if s >= 100) / n, 100.0 * sum(1 for s in a if s == 0) / n)
    best = None
    for t0 in ("09:00", "09:10", "09:20", "09:30"):
        for t1 in ("10:00", "10:30", "11:00", "12:00", "15:30"):
            if t1 <= t0:
                continue
            for dp in (3.0, 4.0, 5.0, 6.0):
                for rk0 in (1, 11, 21, 41):
                    for rk1 in (80, 150, 300, 9999):
                        if rk1 <= rk0:
                            continue
                        for lo in (2.0, 3.0, 5.0):
                            for hi in (8.0, 11.0, 15.0):
                                for ex in (0, 1):
                                    if ex and hi <= EX_LO:
                                        continue
                                    for nh in (0, 1):
                                        R = {"t0": t0, "t1": t1, "dp": dp, "rk0": rk0, "rk1": rk1, "lo": lo, "hi": hi, "ex": ex, "nh": nh}
                                        r = ev(R)
                                        if r and (best is None or r[0] > best[1][0] + 1e-9):
                                            best = (R, r)
    cur = ev(E["rule"])
    rec = {"d": today, "n": len(pool), "base": round(base, 1)}
    if cur:
        rec["cur"] = [round(cur[2], 1), cur[1], round(cur[3]), round(cur[4])]
    # 바꾸는 조건: 현재 규칙보다 보정 점수가 2점 이상 높을 때만(규칙이 매일 흔들리지 않게)
    if best and (cur is None or best[1][0] >= cur[0] + 2.0):
        E["gen"] = E.get("gen", 0) + 1
        E["rule"] = best[0]
        rec["new"] = [round(best[1][2], 1), best[1][1], round(best[1][3]), round(best[1][4])]
        rec["gen"] = E["gen"]
    E["note"] = ""
    E["hist"] = (E.get("hist") or [])[-29:] + [rec]
    save(led_p, L)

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

# ---- 실시간 주도주 TOP10: 전일까지의 기준값(lead_base.json) + 지금 가격·거래대금 → 15:10 분석과 같은 조건·점수 ----
#   조건: 정배열(20>60>120일선) · 5일 평균 거래대금 1,000억↑(오늘은 지금까지 체결분) · 60일 고점의 85%↑ · 20일 상승
#   점수: 후보 사이 순위 합산(60일 30 · 20일 25 · 5일 대금 30 · 고점 근접 15). 15:30 종가로 마감된다.
LEAD_BASE = "/tmp/lead_base.json"
def idx_pct():
    # 지수 등락률(코스피 P·코스닥 Q): 같은 루프의 /tmp/quotes.json
    try:
        it = (load("/tmp/quotes.json", {}) or {}).get("items") or {}
        f = lambda k: float(str((it.get(k) or {}).get("p", "")).replace(",", "").replace("+", ""))
        out = {}
        for k, m in (("KOSPI", "P"), ("KOSDAQ", "Q")):
            try:
                out[m] = f(k)
            except Exception:
                pass
        return out
    except Exception:
        return {}

def lead_live(D, today):
    B = load(LEAD_BASE, {})
    sets = [x for x in (B.get("sets") or []) if x.get("asof", "") < today]
    if not sets:
        return None
    base = sets[-1]
    IX = idx_pct()
    ok = []
    for r in base["rows"]:
        c, n, c5, c20, c60, h59, t4, s19, s59, s119 = r[:10]
        mk = r[10] if len(r) > 10 else ""
        if c not in D or not (c20 and c60 and c5):
            continue
        P, pct, tvT = D[c][1], D[c][2], D[c][3]
        if not P or P <= 0:
            continue
        r20, r60, r5 = (P / c20 - 1) * 100, (P / c60 - 1) * 100, (P / c5 - 1) * 100
        hp = P / max(h59 or P, P)
        tv5 = (t4 + tvT) / 5.0
        al = (s19 + P) / 20 > (s59 + P) / 60 > (s119 + P) / 120
        # 당일 기준(12/08): -3% 초과이면서 그 종목 시장 지수(코스피·코스닥)보다 강해야 '주도'. 시장을 모르면 두 지수 중 높은 쪽과 비교
        ix = IX.get(mk) if mk in IX else (max(IX.values()) if IX else None)
        today_ok = (pct or 0) > -3 and (ix is None or (pct or 0) > ix)
        if tv5 >= 1e11 and hp >= 0.85 and r20 > 0 and al and today_ok:
            ok.append([c, n, r5, r20, r60, tv5, hp, pct, P])
    if not ok:
        return {"asof": base["asof"], "rows": []}
    def rk(i):
        a = sorted(range(len(ok)), key=lambda k: ok[k][i])
        return {k: (j / (len(ok) - 1) if len(ok) > 1 else 1.0) for j, k in enumerate(a)}
    A, Bq, C, Dd, Ee = rk(4), rk(3), rk(5), rk(6), rk(7)
    rows = sorted(([x[0], x[1], round(A[k] * 25 + Bq[k] * 20 + C[k] * 25 + Dd[k] * 15 + Ee[k] * 15, 1), round(x[2], 2), round(x[3], 2), round(x[4], 2), round(x[5] / 1e8), round(x[6] * 100, 1), 1, round(x[7], 2), x[8]]
                   for k, x in enumerate(ok)), key=lambda r: -r[2])[:10]
    return {"asof": base["asof"], "rows": rows, "pool": len(ok)}

def calc(rt_p, hist_p, out_p, led_p=None):
    rt = load(rt_p, None)
    now = datetime.now(KST)
    if not rt or not rt.get("d"):
        return
    wd, hm = now.weekday(), now.hour * 100 + now.minute
    L = led_load(led_p)
    if wd > 4 or hm < 900 or hm >= 1535:         # 정규장만(15:35 이후 정리)
        save(out_p, {"t": now.strftime("%H:%M"), "date": now.strftime("%Y-%m-%d"), "acc": [], "top": [], "led": led_sum(L), "lead": L.get("lead")})
        return
    ts = time.time()
    today = now.strftime("%Y-%m-%d")
    H = load(hist_p, {})
    if H.get("date") != today:
        H = {"date": today, "snaps": [], "caught": {}}
    D = rt["d"]
    if max((x[3] for x in D.values()), default=0) < 5e9:      # 거래대금 값이 비정상(단위 오류 등)이면 포착하지 않음
        save(out_p, {"t": now.strftime("%H:%M"), "date": today, "acc": [], "top": [], "led": led_sum(L), "lead": L.get("lead")})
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
    EVO = L.get("evo") or {}
    RULE = EVO.get("rule") or DEF_RULE
    EVO_ON = EVO.get("gen", 0) > 0                       # 학습으로 규칙이 한 번이라도 바뀐 뒤부터 목록에 적용
    if EVO_ON:
        WH, CH_ = int(RULE["t0"].replace(":", "")), int(RULE["t1"].replace(":", ""))
    else:
        WH, CH_ = WARM_HM, CUT_HM
    warm = hm < WH
    cut = hm >= CH_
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
    # 12/10 목록 보강(사용자 승인): ① 지금 최근 고점을 새로 넘는 중(nh)인 종목만 ② 3일 연속 급등 종목 제외
    #   근거: 장부 가속형 30분 뒤 평균 nh=1 -0.78% vs nh=0 -1.84% / 카페24(12/08 +13%·12/09 +5%·12/10 가속 포착 뒤 30분 -4.4%)
    #   3일 연속 = 직전 2거래일(장부 날짜) 모두 가속·대조군(+5%↑ 거래대금 상위)·상위·신고 신호가 있었던 종목
    pdays = sorted({e["d"] for e in L["ev"] if e["d"] < today})[-2:]
    hot = {}
    for e in L["ev"]:
        if e["d"] in pdays and e["v"] in ("acc", "ctl", "top", "nh", "fast"):
            hot.setdefault(e["c"], set()).add(e["d"])
    run3 = {c for c, ds in hot.items() if len(pdays) == 2 and len(ds) == 2}
    found = {}
    for c, x5 in D.items():
        n, px, pct, tv = x5[:4]
        vol = x5[4] if len(x5) > 4 else 0
        kinds = []
        if pct > MAX_PCT or pct < ACC_MIN_PCT:
            continue
        dp = accel(ref, c, pct, tv, vol, ts, open_min, ACC_DP)
        delta_p = None
        lok = lok2 = rank[c] >= LIST_RK_MIN and not (EX_LO <= pct < EX_HI)       # 2차 규칙(목록용): 대형주·8~11% 구간 제외
        nh0 = False
        if dp is not None:
            mx00 = max((sn["d"][c][0] / 100.0 for sn in snaps if c in sn["d"]), default=None)
            nh0 = mx00 is not None and pct >= mx00
        eok = dp is not None and rule_ok(RULE, tstr, dp, rank[c], pct, nh0)   # 진화 규칙(추적점수 학습) — 목록은 이 규칙을 따른다
        if EVO_ON:
            lok = eok
        lok = lok and nh0 and c not in run3                      # ①·② 목록 보강
        # 12/11 초기 급등형(v4, 시험): 최근 10~15분 상승폭 ≥ 오늘 상승률(막 출발) · 오늘 8% 이하 · 신고가 경신 중 · 거래대금 100위 안 · 3일 연속 제외
        #   근거: 12/02~12/11 장부 가속형 262건 10분 평균 -0.43% vs 이 조건 9건 약 +3.8% (한국피아이엠 12/11 09:37 +17%). 목록에 ⭐ 표시로 v3와 나란히 비교
        e4 = dp is not None and dp >= pct and pct <= 8 and nh0 and rank[c] <= 100 and c not in run3
        lok3 = lok                                                # v3(기존 목록 규칙) 판정은 그대로 따로 기록
        if e4 and not lok:
            lok = True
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
            found[c] = (n, px, pct, tv, kinds, delta_p, vol, nhk, e4)
        # ---- 장부(측정)용 신호: 목록 표시와 별개로 기록만 한다 ----
        if dp is not None:                                        # 장부: 1차 가속형(필터 전) 그대로 기록해 비교
            fire("acc", c, n, px, pct, tv, {"dp": round(dp, 1), "rk": rank[c], "nh": 1 if nh0 else 0})
            if eok:
                fire("evo", c, n, px, pct, tv, {"dp": round(dp, 1), "rk": rank[c], "g": EVO.get("gen", 0)})   # 진화 규칙 목록 신호(세대 기록)
            if e4:
                fire("v4", c, n, px, pct, tv, {"dp": round(dp, 1), "rk": rank[c]})
            if lok3:
                fire("v3", c, n, px, pct, tv, {"dp": round(dp, 1), "rk": rank[c], "g": EVO.get("gen", 0)})    # 12/10 목록(진화 규칙 + 신고가 + 3일 연속 제외) — evo와 비교
            if nhk:
                fire("nh", c, n, px, pct, tv, {"dp": round(dp, 1)})       # 가속 + 최근 18분 최고치 경신 중
            if lok2 and WARM_HM <= hm < CUT_HM:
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
    for c, (n, px, pct, tv, kinds, dp, vol, nhk, e4) in found.items():
        if warm or cut:                                           # 09:30 전·12:00 이후는 목록에 올리지 않는다
            break
        old = caught.get(c)
        ks = sorted(set(kinds) | set(old["k"] if old else []), key=lambda x: ["가속", "상위"].index(x))
        caught[c] = {"n": n, "px": px, "p": pct, "v": round(tv / 1e8), "q": round(vol / 1e4), "k": ks, "dp": dp if dp is not None else (old or {}).get("dp"),
                     "first": old["first"] if old else now.strftime("%H:%M"), "last": now.strftime("%H:%M"), "lt": ts,
                     "fp": old.get("fp", px) if old else px, "nh": bool(nhk or (old or {}).get("nh")), "e4": bool(e4 or (old or {}).get("e4"))}
        if old:
            for kk in ("mx", "mn"):
                if kk in old:
                    caught[c][kk] = old[kk]
    for c in [c for c, x in caught.items() if ts - x["lt"] > HOLD_MIN * 60]:
        del caught[c]
    for c in [c for c in caught if c in D and D[c][2] > MAX_PCT]:   # 이미 15%를 넘긴 종목은 목록에서도 뺀다
        del caught[c]
    # 12/11 순간포착 푸시 알림: 목록(가속)에 새로 올라온 종목을 하루 한 번만 알림 대상으로 기록 → 워크플로가 서버(/pub/push)로 발송
    try:
        pushed = H.setdefault("pushed", [])
        newp = [(c, x["n"], x.get("p")) for c, x in caught.items() if "가속" in x.get("k", []) and x.get("lt") == ts and c not in pushed]
        if newp:
            pushed.extend(c for c, _, _ in newp)
            save("/tmp/push_new.json", {"t": now.strftime("%H:%M"), "items": [{"c": c, "n": n, "p": p} for c, n, p in newp]})
    except Exception:
        pass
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
    try:                                                   # 실시간 주도주(장중 매분 갱신, 15:30 이후 계산분이 종가 마감본)
        LL = lead_live(D, today)
        if LL is not None:
            LL.update({"d": today, "t": tstr, "fin": 1 if hm >= 1530 else 0})
            L["lead"] = LL
    except Exception as e:
        print("실시간 주도주 오류(무시):", e)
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
        return {"c": c, "n": x["n"], "p": x["p"], "px": x.get("px"), "k": x["k"], "dp": x.get("dp"), "v": x["v"], "q": x.get("q"), "at": x["first"], "up": x["last"], "fp": x.get("fp"), "nh": 1 if x.get("nh") else 0, "e4": 1 if x.get("e4") else 0}
    # 가속형 7 + 상위형 7: 가속형이면서 상위형인 종목은 가속형에 넣고 맨 위에 배치, 상위형은 가속형에 없는 종목만
    # 정렬: 지금 기준을 충족 중인 종목 먼저 → 가속형은 (상위형 겹침, 최근 상승폭 큰 순), 상위형은 등락률 높은 순. 기준에서 벗어난 종목은 뒤로
    acc = sorted((kv for kv in caught.items() if "가속" in kv[1]["k"]), key=lambda kv: (kv[1]["lt"] != ts, not kv[1].get("e4"), not kv[1].get("nh"), ("상위" not in kv[1]["k"]), -(kv[1].get("dp") or 0), -kv[1]["p"]))[:MAXN]
    top = []                                                  # 상위형은 장부 1차 판정(30분·1시간·2시간 모두 최하위)으로 목록에서 제외 — 장부에는 계속 기록
    if cut:
        acc = []
    o = {"t": now.strftime("%H:%M"), "date": today, "acc": [row(c, x) for c, x in acc], "top": [row(c, x) for c, x in top], "led": led_sum(L), "lead": L.get("lead")}
    if warm:
        o["warm"] = "%s" % RULE["t0"] if EVO_ON else "09:10"
    if cut:
        o["cut"] = "%s" % RULE["t1"] if EVO_ON else "10:30"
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
        elif sys.argv[1] == "tune":
            tune(sys.argv[2])
        elif sys.argv[1] == "merge":
            merge(sys.argv[2], sys.argv[3])
    except Exception as e:
        print("surge 오류(무시):", e)
