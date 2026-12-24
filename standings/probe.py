import re,json,time,sys
sys.path.insert(0,'.')
from standings.build import *
import requests, html
S=requests.Session(); S.headers.update(UA)
raw=lambda t:get("https://en.wikipedia.org/w/index.php",params={"title":t,"action":"raw"}).text
def pages(host,path,titles,gap=.5):
    out={}
    for i in range(0,len(titles),50):
        r=S.get(f"https://{host}{path}",params=dict(action="query",titles="|".join(titles[i:i+50]),prop="revisions",rvprop="content",rvslots="main",redirects=1,format="json",formatversion=2),timeout=60); r.raise_for_status(); d=r.json()["query"]
        red={x["from"]:x["to"] for x in d.get("normalized",[])}|{}; red2={x["from"]:x["to"] for x in d.get("redirects",[])}
        by={p["title"]:p["revisions"][0]["slots"]["main"]["content"] for p in d["pages"] if p.get("revisions")}
        for t in titles[i:i+50]:
            a=red.get(t,t); a=red2.get(a,a); out[t]=by.get(a)
        time.sleep(gap)
    return out
res={}
for k,(code,folder,name,flag,art,o) in FOOTBALL.items():
    art=art.format(y="2026–27"); text=raw(art); pat=r"\|\s*name_(\w+)\s*=\s*\[\[([^\]|]*)(?:\|([^\]]*))?\]\]"; found=re.findall(pat,text)
    if len(found)<10:
        for t in dict.fromkeys(re.findall(r"\{\{\s*(20[^{}|\n]*table[^{}|\n]*)",text)): found+=re.findall(pat,raw("Template:"+t))
    P=pages("en.wikipedia.org","/w/api.php",[a.strip() for _,a,_ in found]); L=[]
    for c,a,b in found:
        t=P.get(a.strip()) or ""; g=lambda n:(m.group(1).upper() if (m:=re.search(r"\|\s*"+n+r"\s*=\s*#?([0-9a-fA-F]{6})\b",t)) else None)
        L.append("~".join(str(x) for x in (c,(b or a).strip(),g("body1"),g("leftarm1"),g("shorts1"),g("socks1"))))
    print("CLUB",k,"|".join(L))
r=get("https://liquipedia.net/counterstrike/api.php",params=dict(action="parse",page="Valve_Regional_Standings",prop="text",format="json")).json()["parse"]["text"]["*"]
part=r[r.index("Unofficial Global VRS"):]; body=part[part.index("<table"):part.index("</table>")]; T=[]
for tr in body.split("<tr")[1:101+1]:
    m=re.search(r'data-highlighting-class="([^"]+)".*?href="/counterstrike/([^"]+)" title="([^"]+)"',tr,re.S)
    if m: T.append((html.unescape(m[1]),html.unescape(m[3]),re.findall(r'class="flag"><img alt="([^"]+)"',tr)))
time.sleep(3)
P=pages("liquipedia.net","/counterstrike/api.php",[t[1] for t in T],3)
for n,p,f in T:
    t=P.get(p) or ""; loc=re.findall(r"\|\s*(location\d?|region|country)\s*=\s*([^\n|]*)",t[:6000]); print("CS",n,"~",p,"~",loc[:4],"~",f)
