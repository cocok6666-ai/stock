#!/usr/bin/env python3
"""자동 갱신 감시: 갱신 시각이 지났는데 데이터가 오래됐으면 해당 워크플로를 다시 실행한다.
- 국내 종목분석: 평일 15:00 목록 / 15:10 통계 (마감 20분·10분 전 기준 아님, 사용자가 정한 시각)
- 미국 종목분석: 미국장 마감 20분 전 목록 / 10분 전 통계 (서머타임 자동 반영)
- 시세(quotes): 장 시간대(월요일은 시작 60분 전부터)에 15분 넘게 갱신 없으면 재실행
국내 15:00/15:10 분은 시세 수집 루프가 1분마다 호출해 정각 직후 실행한다.
이미 실행 중이거나 최근 12분 안에 실행된 워크플로는 건드리지 않는다. 호출: quotes.yml 끝, watchdog.yml(10분 주기·push).
GitHub 예약은 수 시간 늦을 수 있어, 평일 아침 브리핑(brief.json) push 도 watchdog.yml 을 깨운다."""
import json, subprocess, sys
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

KST, ET = ZoneInfo("Asia/Seoul"), ZoneInfo("America/New_York")
now = datetime.now(KST)

def sh(*a):
    return subprocess.run(a, capture_output=True, text=True).stdout

def parse(s):
    try:
        return datetime.fromisoformat(s)
    except Exception:
        return None

def load(path):
    try:
        return json.load(open(path, encoding="utf-8"))
    except Exception:
        return {}

def recently_active(wf):
    try:
        runs = json.loads(sh("gh", "run", "list", "--workflow", wf, "--limit", "6", "--json", "status,createdAt"))
    except Exception:
        return False
    for r in runs:
        t = parse((r.get("createdAt") or "").replace("Z", "+00:00"))
        age = now - t.astimezone(KST) if t else timedelta(0)
        if r.get("status") in ("queued", "in_progress", "waiting", "requested", "pending"):
            # 25분 넘게 대기·실행 중인 회차는 멈춘 것(GitHub 쪽 장애로 '대기'에 영원히 남는 경우가 있음, 12/08 04:14~06:24 시세 정체)
            # → 살아 있는 것으로 보지 않고 재실행을 막지 않는다
            if age < timedelta(minutes=25):
                return True
            continue
        if t and age < timedelta(minutes=12):
            return True
    return False

def dispatch(wf, why, mode=None):
    if recently_active(wf):
        print("건너뜀(실행 중/최근 실행):", wf, why); return
    cmd = ["gh", "workflow", "run", wf, "--ref", "main"] + (["-f", f"mode={mode}"] if mode else [])
    print("재실행:", wf, mode or "", "-", why, "→", subprocess.run(cmd, capture_output=True, text=True).returncode)

stats, stocks, stocks_us = load("stats.json"), load("stocks.json"), load("stocks_us.json")
wd = now.weekday() < 5

# ---- 국내: 15:00 목록 → 15:10 통계 (정각에 맞춰 즉시 실행; 정기 실행 지연에 의존하지 않음) ----
if wd:
    d = now.replace(hour=0, minute=0, second=0, microsecond=0)
    t15, t1510 = d.replace(hour=15), d.replace(hour=15, minute=10)
    up = parse(stocks.get("updated", ""))
    at = parse(((stats.get("meta") or {}).get("kr") or {}).get("at", ""))
    list_ok = bool(up and up >= t15)
    if now >= t15 + timedelta(seconds=20) and not list_ok:
        dispatch("stocks.yml", "종목 목록 15:00 미갱신")
    # 15:07:30부터 미리 실행해 두면 작업이 15:09:30까지 기다렸다가 계산 → 15:10:00 정각 게시(러너 준비·계산 시간만큼 앞당김)
    # 12/11 보강: 15:00 목록 갱신이 늦어도 15:08:30부터는 무조건 띄움(작업이 15:09:15에 최신 목록을 다시 받아 계산)
    if now >= t1510 - timedelta(seconds=150) and (list_ok or now >= t1510 - timedelta(seconds=120)) and (not at or at < t1510 - timedelta(seconds=60)):
        dispatch("screen.yml", "국내 분석통계 15:10 게시(사전 대기 실행)", "kr")
    # FT 정산: 09:06 이후 바로(어제 선정분의 오늘 시가·09:05 결과) — 15:10까지 기다리지 않음
    t906 = d.replace(hour=9, minute=6)
    ftat = parse(((stats.get("meta") or {}).get("ft") or {}).get("at", ""))
    if t906 <= now < t15 and (not ftat or ftat < t906):
        dispatch("screen.yml", "FT 정산(09:06)", "settle")

# ---- 미국: 마감 20분 전 목록 → 10분 전 통계 (정시에 맞춰 즉시 실행) ----
e = now.astimezone(ET)
for back in range(-1, 4):
    day = (e - timedelta(days=back)).date()
    if day.weekday() >= 5:
        continue
    close = datetime(day.year, day.month, day.day, 16, 0, tzinfo=ET).astimezone(KST)
    t_list, t_stat = close - timedelta(minutes=20), close - timedelta(minutes=10)
    if t_list <= now < close + timedelta(hours=20):
        up = parse(stocks_us.get("updated", ""))
        at = parse(((stats.get("meta") or {}).get("us") or {}).get("at", ""))
        list_ok = bool(up and up >= t_list)
        if now >= t_list + timedelta(seconds=20) and not list_ok:
            dispatch("stocks.yml", f"미국 종목 목록 미갱신(마감 {close:%m/%d %H:%M} KST)")
        if now >= t_stat and list_ok and (not at or at < t_stat):
            dispatch("screen.yml", f"미국 분석통계 미갱신(마감 {close:%m/%d %H:%M} KST)", "us")
        break

# ---- 시세(quotes): 장 시간대 15분 이상 정체 ----
def in_window(n):
    d, hm = n.isoweekday(), n.hour * 100 + n.minute
    return (d <= 5 and hm >= 650) or (2 <= d <= 6 and hm < 650)

def opening_soon(n):  # 월요일 05:50~06:49: 주말 뒤 첫 장 시작 전 60분
    return not in_window(n) and in_window(n + timedelta(minutes=60))

if (in_window(now) or opening_soon(now)) and not __import__('os').environ.get('WD_NO_QUOTES'):
    import base64, os
    repo = os.environ.get("GITHUB_REPOSITORY", "cocok6666-ai/stock")
    try:
        c = json.loads(sh("gh", "api", f"repos/{repo}/contents/quotes.json?ref=data"))
        q = json.loads(base64.b64decode(c["content"]))
        qa = parse(q.get("updated", ""))
    except Exception:
        qa = None
    if not qa or now - qa > timedelta(minutes=15):
        dispatch("quotes.yml", "시세 15분 이상 정체")
print("감시 완료", now.strftime("%m/%d %H:%M KST"))
