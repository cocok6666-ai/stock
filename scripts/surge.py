#!/usr/bin/env python3
"""장중 급등 포착 (국내 KOSPI·KOSDAQ 보통주)
  calc  : python3 surge.py calc  <rt_full.json> <hist.json> <surge.json>
  merge : python3 surge.py merge <surge.json> <quotes.json>     (quotes.json 에 "surge" 키로 합침)
기준
  가속형 = 약 10~15분 사이 등락률이 +3.0%p 이상 오르고, 같은 구간 거래대금·거래량이 오늘 평균 분당 값의 3배 이상(거래대금 증가분 10억원 이상), 현재 +2% 이상
  상위형 = 현재 등락률 +8% 이상이면서 거래대금 상위 40위·거래량 상위 100위 이내(거래대금 30억 이상)
상승률 15% 초과 종목은 제외(이미 상한가권). 포착된 종목은 마지막으로 기준을 충족한 뒤 30분 동안 목록에 남긴다. 가속형 최대 7 + 상위형 최대 7. 두 기준을 모두 만족한 종목은 가속형에 포함하고 맨 위에 둔다.
"""
import json, sys, time, os
from datetime import datetime, timezone, timedelta
KST = timezone(timedelta(hours=9))
SNAP_GAP, KEEP_MIN, HOLD_MIN, MAXN = 150, 18, 30, 7      # 스냅샷 간격(초)·보관(분)·표시유지(분)·최대 표시
ACC_DP, ACC_RATIO, ACC_MIN_DELTA, ACC_MIN_PCT = 3.0, 3.0, 10e8, 2.0
MAX_PCT = 15.0                                            # 상승률 15% 초과(상한가 근접·도달) 종목은 제외
TOP_PCT, TOP_RANK = 8.0, 40
ACC_VOL_RATIO, TOP_VOL_RANK = 3.0, 100                    # 거래량: 가속형=같은 구간 분당 거래량이 오늘 평균의 3배 이상 / 상위형=거래량 상위 100위 이내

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

def calc(rt_p, hist_p, out_p):
    rt = load(rt_p, None)
    now = datetime.now(KST)
    if not rt or not rt.get("d"):
        return
    wd, hm = now.weekday(), now.hour * 100 + now.minute
    if wd > 4 or hm < 900 or hm >= 1535:         # 정규장만(15:35 이후 정리)
        save(out_p, {"t": now.strftime("%H:%M"), "date": now.strftime("%Y-%m-%d"), "acc": [], "top": []})
        return
    ts = time.time()
    today = now.strftime("%Y-%m-%d")
    H = load(hist_p, {})
    if H.get("date") != today:
        H = {"date": today, "snaps": [], "caught": {}}
    D = rt["d"]
    if max((x[3] for x in D.values()), default=0) < 5e9:      # 거래대금 값이 비정상(단위 오류 등)이면 포착하지 않음
        save(out_p, {"t": now.strftime("%H:%M"), "date": today, "acc": [], "top": []})
        return
    # 거래대금 상위 순위
    rank = {c: i + 1 for i, c in enumerate(sorted(D, key=lambda c: -D[c][3]))}
    vrank = {c: i + 1 for i, c in enumerate(sorted(D, key=lambda c: -(D[c][4] if len(D[c]) > 4 else 0)))}
    open_min = max(1.0, (now.hour * 60 + now.minute) - 540)   # 09:00 이후 경과 분
    snaps = H["snaps"]
    # 비교 기준 스냅샷: 8분 이상 지난 것 중 가장 최근(약 10~15분 전)
    ref = None
    for sn in reversed(snaps):
        if ts - sn["ts"] >= 8 * 60:
            ref = sn
            break
    found = {}
    for c, x5 in D.items():
        n, px, pct, tv = x5[:4]
        vol = x5[4] if len(x5) > 4 else 0
        kinds = []
        delta_p = None
        if pct > MAX_PCT:
            continue
        if ref and c in ref["d"]:
            rv = ref["d"][c]
            p0, v0 = rv[0], rv[1]
            q0 = rv[2] if len(rv) > 2 else None                 # 기준 시점 누적 거래량(만주 단위 아님, 천주)
            win = max(1.0, (ts - ref["ts"]) / 60.0)
            dp = pct - p0 / 100.0
            dv = tv - v0 * 1e8
            avg = (v0 * 1e8) / max(1.0, open_min - win)           # 기준 시점까지의 평균 분당 거래대금
            if dp >= ACC_DP and pct >= ACC_MIN_PCT and dv >= ACC_MIN_DELTA and avg > 0 and (dv / win) >= ACC_RATIO * avg and vol_ok(vol, q0, win, open_min):
                kinds.append("가속")
                delta_p = round(dp, 1)
        if pct >= TOP_PCT and rank[c] <= TOP_RANK and vrank[c] <= TOP_VOL_RANK and tv >= 30e8:
            kinds.append("상위")
        if kinds:
            found[c] = (n, px, pct, tv, kinds, delta_p, vol)
    caught = H["caught"]
    for cc in [cc for cc, x in caught.items() if x["k"] == ["상위"] and x["v"] < 30]:   # 단위 오류 시기에 잡힌 거래대금 미달 종목 정리
        del caught[cc]
    for c, (n, px, pct, tv, kinds, dp, vol) in found.items():
        old = caught.get(c)
        ks = sorted(set(kinds) | set(old["k"] if old else []), key=lambda x: ["가속", "상위"].index(x))
        caught[c] = {"n": n, "px": px, "p": pct, "v": round(tv / 1e8), "q": round(vol / 1e4), "k": ks, "dp": dp if dp is not None else (old or {}).get("dp"),
                     "first": old["first"] if old else now.strftime("%H:%M"), "last": now.strftime("%H:%M"), "lt": ts}
    for c in [c for c, x in caught.items() if ts - x["lt"] > HOLD_MIN * 60]:
        del caught[c]
    for c in [c for c in caught if c in D and D[c][2] > MAX_PCT]:   # 이미 15%를 넘긴 종목은 목록에서도 뺀다
        del caught[c]
    for c, x in caught.items():          # 목록에 남은 종목도 현재 시세로 갱신 (현재 기준 충족 여부는 lt==ts)
        if c in D and c not in found:
            x["px"], x["p"], x["v"], x["q"] = D[c][1], D[c][2], round(D[c][3] / 1e8), round((D[c][4] if len(D[c]) > 4 else 0) / 1e4)
    # 스냅샷 저장(거래대금 5억 이상·상위 800개만, 값은 정수로 압축)
    if not snaps or ts - snaps[-1]["ts"] >= SNAP_GAP:
        top = sorted((c for c in D if D[c][3] >= 5e8), key=lambda c: -D[c][3])[:800]
        snaps.append({"ts": round(ts), "d": {c: [round(D[c][2] * 100), round(D[c][3] / 1e8), round((D[c][4] if len(D[c]) > 4 else 0) / 1000)] for c in top}})
    H["snaps"] = [x for x in snaps if ts - x["ts"] <= KEEP_MIN * 60]
    save(hist_p, H)
    def row(c, x):
        return {"c": c, "n": x["n"], "p": x["p"], "px": x.get("px"), "k": x["k"], "dp": x.get("dp"), "v": x["v"], "q": x.get("q"), "at": x["first"], "up": x["last"]}
    # 가속형 7 + 상위형 7: 가속형이면서 상위형인 종목은 가속형에 넣고 맨 위에 배치, 상위형은 가속형에 없는 종목만
    # 정렬: 지금 기준을 충족 중인 종목 먼저 → 가속형은 (상위형 겹침, 최근 상승폭 큰 순), 상위형은 등락률 높은 순. 기준에서 벗어난 종목은 뒤로
    acc = sorted((kv for kv in caught.items() if "가속" in kv[1]["k"]), key=lambda kv: (kv[1]["lt"] != ts, ("상위" not in kv[1]["k"]), -(kv[1].get("dp") or 0), -kv[1]["p"]))[:MAXN]
    top = sorted((kv for kv in caught.items() if "가속" not in kv[1]["k"]), key=lambda kv: (kv[1]["lt"] != ts, -kv[1]["p"]))[:MAXN]
    save(out_p, {"t": now.strftime("%H:%M"), "date": today, "acc": [row(c, x) for c, x in acc], "top": [row(c, x) for c, x in top]})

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
            calc(sys.argv[2], sys.argv[3], sys.argv[4])
        elif sys.argv[1] == "merge":
            merge(sys.argv[2], sys.argv[3])
    except Exception as e:
        print("surge 오류(무시):", e)
