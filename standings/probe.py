import requests,re
r=requests.get("https://liquipedia.net/counterstrike/api.php",params=dict(action="parse",page="Valve_Regional_Standings",prop="text|revid",format="json"),headers={"User-Agent":"Owltips-standings/1.0 (https://owltips.app)","Accept-Encoding":"gzip"},timeout=60)
print("STATUS",r.status_code,len(r.text)); t=r.json()["parse"]["text"]["*"] if r.ok else r.text[:500]
print("UPD",re.findall(r"Last updated:[^<]{0,40}",t)[:6]); i=t.find("Unofficial Global VRS"); print("HTML",i,repr(t[i-200:i+3500]))
for m in list(re.finditer(r"<table",t))[:8]: print("TAB",m.start(),repr(t[m.start():m.start()+160]))
