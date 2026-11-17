"""모든 크롭 폴더의 세트 지문을 미리 재배치(reflow)해 flow/*.png 로 만들고 manifest.json 의 passages[].flow 에 기록한다.
수학은 해설 그림(sol_images)도 오답노트 뒷면 단 높이(155mm)에 맞춰 잘라 questions[].sol_flow 에 기록한다.
사이트(note.html)는 그림만 쓰므로 여기서 한 번 계산해 두면 브라우저에서 픽셀 분석을 할 필요가 없다.
사용: python tools/prepare_flow.py [폴더이름 패턴...]   (없으면 오답노트_크롭/* 전부)
"""
import os, sys, json, glob
from PIL import Image
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from reflow import reflow
from crop_sol import full_intent

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
ROOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "오답노트_크롭")
pats = sys.argv[1:] or ["*"]
dirs = sorted({d for p in pats for d in glob.glob(os.path.join(ROOT, p)) if os.path.exists(os.path.join(d, "manifest.json"))})
for d in dirs:
    mp = os.path.join(d, "manifest.json")
    mf = json.load(open(mp, encoding="utf-8"))
    n = 0
    for p in mf["passages"]:
        pieces = [os.path.join(d, f) for f in p["images"]]
        if len(pieces) < 2:
            p["flow"] = p["images"]; continue
        os.makedirs(os.path.join(d, "flow"), exist_ok=True)
        W = max(Image.open(x).width for x in pieces)
        out = reflow(pieces, os.path.join(d, "flow", f"set{p['range']}"), col_h=int(W * 238 / 91))
        p["flow"] = [os.path.relpath(x, d).replace("\\", "/") for x in out]; n += 1
    ns = 0
    for q in mf["questions"]:   # 두 줄로 접힌 출제의도 잇기(이미 온전하면 그대로)
        q["intent"] = full_intent(q.get("intent"), q.get("sol_text", ""))
    if mf["exam"].get("subject") == "수학":
        for q in mf["questions"]:
            pieces = [os.path.join(d, f) for f in q.get("sol_images") or []]
            if not pieces: continue
            W = max(Image.open(x).width for x in pieces)
            if len(pieces) == 1 and Image.open(pieces[0]).height * 91 / W <= 155:
                q["sol_flow"] = q["sol_images"]; continue
            os.makedirs(os.path.join(d, "flow"), exist_ok=True)
            out = reflow(pieces, os.path.join(d, "flow", f"sol{q['no']:02d}"), col_h=int(W * 155 / 91))
            if len(out) > 2:   # 세 단이 되면 두 단으로 다시 — 조금 길어도 노트가 높이에 맞춰 줄이는 쪽이 세 단보다 읽기 좋다
                H = sum(Image.open(x).height for x in pieces) + 6 * (len(pieces) - 1)
                out = reflow(pieces, os.path.join(d, "flow", f"sol{q['no']:02d}"), col_h=int(H / 2 * 1.08))
            q["sol_flow"] = [os.path.relpath(x, d).replace("\\", "/") for x in out]; ns += 1
    json.dump(mf, open(mp, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(f"{os.path.basename(d)}: 지문 {len(mf['passages'])}개 중 재배치 {n}개" + (f" · 해설 재배치 {ns}개" if ns else ""))
