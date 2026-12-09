import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from src.settlement import fetch_text, TreeParser, descendants
html = fetch_text("https://results.tennisdata.com/en")
print("TDI_HTML_LENGTH", len(html))
for token in ("Copenhagen", "Chopra", "La Paz", "/en/results/"):
    i = html.find(token)
    print("TOKEN", token, "INDEX", i, "SNIP", html[max(0, i-500):i+1200] if i >= 0 else "")
parser = TreeParser()
parser.feed(html)
count = 0
for a in descendants(parser.root, tag="a"):
    href = a.attrs.get("href") or ""
    if "/en/results/" in href:
        print("RESULT_LINK", href, "TITLE", a.attrs.get("title"), "TEXT", a.text())
        p = a.parent
        for depth in range(3):
            if p is None: break
            print("PARENT", depth, "TAG", p.tag, "CLASS", p.attrs.get("class"), "TEXT", p.text()[:500])
            p = p.parent
        count += 1
        if count >= 5: break
print("RESULT_LINK_COUNT_SAMPLE", count)

print('TDI_INSPECT_DONE')

target = None
for a in descendants(parser.root, tag="a"):
    if "K.Chopra" in a.text() and "/en/results/" in (a.attrs.get("href") or ""):
        target = a.attrs.get("href")
        break
if target:
    detail = fetch_text("https://results.tennisdata.com" + target)
    print("DETAIL_URL", target, "DETAIL_LENGTH", len(detail))
    for token in ("Completed on", "K.Chopra", "B.Arias", "Point by Point", "score", "setScore", "winner"):
        i = detail.find(token)
        print("DETAIL_TOKEN", token, "INDEX", i, "SNIP", detail[max(0, i-600):i+1800] if i >= 0 else "")
