import re,json,time,collections,sys
sys.path.insert(0,'.')
from standings.build import *
import requests
def last(u):
    r=requests.get(u,headers=UA,timeout=40); rows=[x for x in csv.DictReader(io.StringIO(r.content.decode('utf-8-sig','replace')))]; q=[x for x in rows if x.get('Season')=='2026/2027']; print("CSV",u[-12:],r.status_code,r.headers.get('last-modified'),len(q),q[-1] and {k:q[-1][k] for k in('Date','Home','Away','HG','AG')})
for c in ('POL','DNK','AUT','ROU','SWZ'):
    try: last(f"https://www.football-data.co.uk/new/{c}.csv")
    except Exception as e: print("CSV",c,e)
raw=lambda t:get("https://en.wikipedia.org/w/index.php",params={"title":t,"action":"raw"}).text
teams={}
for k,(code,folder,name,flag,art,o) in FOOTBALL.items():
    art=art.format(y="2026–27"); text=raw(art); found=re.findall(r"\|\s*name_(\w+)\s*=\s*\[\[([^\]|]*)(?:\|([^\]]*))?\]\]",text)
    if len(found)<10:
        for t in dict.fromkeys(re.findall(r"\{\{\s*(20[^{}|\n]*table[^{}|\n]*)",text)): found+=re.findall(r"\|\s*name_(\w+)\s*=\s*\[\[([^\]|]*)(?:\|([^\]]*))?\]\]",raw("Template:"+t))
    teams[k]={a:(b or a) for _,a,b in found}
teams["nba"]={v:v for c in NBA.values() for v in c.values()}; teams["nhl"]={v:v for c in NHL.values() for v in c.values()}
S=requests.Session(); S.headers.update(UA)
def api(host,**p): p.update(format="json",formatversion=2); r=S.get(f"https://{host}/w/api.php",params=p,timeout=40); r.raise_for_status(); time.sleep(.3); return r.json()
tot=collections.Counter(); lic=collections.Counter()
for k,m in teams.items():
    ts=list(m); q={}
    for i in range(0,len(ts),50):
        d=api("en.wikipedia.org",action="query",titles="|".join(ts[i:i+50]),prop="pageprops",ppprop="wikibase_item",redirects=1)["query"]; back={x["to"]:x["from"] for x in d.get("redirects",[])}
        for p in d["pages"]: q[back.get(p["title"],p["title"])]=p.get("pageprops",{}).get("wikibase_item")
    ids=[v for v in q.values() if v]; ent={}
    for i in range(0,len(ids),50): ent|=api("www.wikidata.org",action="wbgetentities",ids="|".join(ids[i:i+50]),props="claims")["entities"]
    logo={}
    for t,i in q.items():
        c=[x for x in ent.get(i,{}).get("claims",{}).get("P154",[]) if x["mainsnak"].get("datavalue")]
        if c:
            c=[x for x in c if x["rank"]=="preferred"] or [x for x in c if not x.get("qualifiers",{}).get("P582")] or c; logo[t]=c[-1]["mainsnak"]["datavalue"]["value"]
    info={}
    fs=["File:"+f for f in logo.values()]
    for i in range(0,len(fs),50):
        for p in api("commons.wikimedia.org",action="query",titles="|".join(fs[i:i+50]),prop="imageinfo",iiprop="url|extmetadata|size",iiurlwidth=64)["query"]["pages"]:
            if p.get("imageinfo"): info[p["title"]]=p["imageinfo"][0]["extmetadata"].get("LicenseShortName",{}).get("value")
    for v in info.values(): lic[v]+=1
    print("LOGO",k,len(m),"drużyn,",len(logo),"z logo; brak:",[m.get(t,t) for t in ts if t not in logo][:14]); print("  pliki",list(logo.items())[:4])
print("LIC",lic.most_common(15))
