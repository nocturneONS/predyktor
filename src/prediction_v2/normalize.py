"""ML v2 source normalization. No fuzzy identity guesses; no outcome odds."""
from __future__ import annotations
import csv, json, re, unicodedata
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LEGACY = {"ATP": ("ATP", "Challanger", "Qualify"), "WTA": ("WTA",)}
NEW = {"ATP": "data/archives/atp-2026.csv", "WTA": "data/archives/wta-2026.csv"}
ALIASES = ROOT / "data/player_aliases_ml_v2.json"

def clean(v):
    return str(v or "").strip()

def norm_name(v):
    s = unicodedata.normalize("NFKD", clean(v))
    s = "".join(c for c in s if not unicodedata.combining(c)).casefold()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", s).split())

def read_rows(path):
    with path.open(encoding="utf-8-sig", newline="") as f:
        yield from csv.DictReader(f)

def number(v):
    try: return float(v) if clean(v) else None
    except (TypeError, ValueError): return None

def canonical_pair(id_a, id_b, winner):
    if not id_a or not id_b or id_a == id_b or winner not in (id_a, id_b): return None
    a, b = sorted((str(id_a), str(id_b)))
    return a, b, int(str(winner) == a)

def identity_index(tour):
    idx = defaultdict(set)
    for folder in LEGACY[tour]:
            d = ROOT / "archiwum" / folder
            if not d.exists(): continue
            for p in d.glob("*.csv"):
                for row in read_rows(p):
                    for side in ("winner", "loser"):
                        name, pid = norm_name(row.get(side+"_name")), clean(row.get(side+"_id"))
                        if name and pid: idx[name].add(pid)
    return idx

def load_aliases():
    if not ALIASES.exists(): return {}
    raw = json.loads(ALIASES.read_text(encoding="utf-8"))
    return {norm_name(k): clean(v) for k,v in raw.items() if norm_name(k) and clean(v)}

def resolve(name, idx, aliases):
    key = norm_name(name)
    if not key: return None, "missing_name"
    if key in aliases: return aliases[key], "explicit_alias"
    ids = idx.get(key, set())
    if len(ids) == 1: return next(iter(ids)), "exact_legacy_name"
    if len(ids) > 1: return None, "ambiguous_legacy_name"
    # Order-independent exact matching is allowed only for complete name tokens.
    # Initials and abbreviated tokens are intentionally excluded.
    tokens = key.split()
    if len(tokens) >= 2 and all(len(token) > 1 for token in tokens):
        signature = tuple(sorted(tokens))
        matches = set()
        for candidate, candidate_ids in idx.items():
            parts = candidate.split()
            if len(parts) >= 2 and all(len(token) > 1 for token in parts) and tuple(sorted(parts)) == signature:
                matches.update(candidate_ids)
        if len(matches) == 1: return next(iter(matches)), "exact_full_token_set"
        if len(matches) > 1: return None, "ambiguous_full_token_set"
    return None, "unmapped_name"

def legacy(row, tour, folder, path, rownum):
    win, lose = clean(row.get("winner_id")), clean(row.get("loser_id"))
    pair = canonical_pair(win, lose, win)
    if not pair: return None, "invalid_player_ids_or_winner"
    a,b,y = pair
    winner_a = win == a
    post = {}
    for stat in ("ace","df","svpt","1stIn","1stWon","2ndWon","SvGms","bpSaved","bpFaced"):
        w,l = row.get("w_"+stat), row.get("l_"+stat)
        post["postmatch_"+stat.lower()+"_a"] = w if winner_a else l
        post["postmatch_"+stat.lower()+"_b"] = l if winner_a else w
    return ({
        "tour":tour, "competition_level":{"ATP":"ATP_TOUR","WTA":"WTA_TOUR","Challanger":"CHALLENGER","Qualify":"QUALIFYING"}[folder],
        "match_date":clean(row.get("tourney_date")), "tournament_id":clean(row.get("tourney_id")),
        "tournament_name":clean(row.get("tourney_name")), "surface":clean(row.get("surface")) or None,
        "indoor":clean(row.get("indoor")) or None, "round":clean(row.get("round")) or None,
        "best_of":clean(row.get("best_of")) or None, "player_a_id":a, "player_b_id":b,
        "player_a_name":clean(row.get("winner_name")) if winner_a else clean(row.get("loser_name")),
        "player_b_name":clean(row.get("loser_name")) if winner_a else clean(row.get("winner_name")),
        "target_a_win":y, "score":clean(row.get("score")), "result_type":"regular",
        "duration_minutes":number(row.get("minutes")), "source_format":"legacy_sackmann",
        "source_file":path.relative_to(ROOT).as_posix(), "source_row":rownum,
        "has_advanced_stats":False, "has_mto":False, "has_duration":bool(clean(row.get("minutes"))),
        "has_prematch_odds":False, "stats_completeness":"legacy", **post,
        "a_rank_pre":row.get("winner_rank") if winner_a else row.get("loser_rank"),
        "b_rank_pre":row.get("loser_rank") if winner_a else row.get("winner_rank"),
        "a_rank_points_pre":row.get("winner_rank_points") if winner_a else row.get("loser_rank_points"),
        "b_rank_points_pre":row.get("loser_rank_points") if winner_a else row.get("winner_rank_points"),
    }, None)

def new(row, tour, path, rownum, idx, aliases):
    na,nb = clean(row.get("player_a")),clean(row.get("player_b"))
    ia,ra = resolve(na,idx,aliases); ib,rb = resolve(nb,idx,aliases)
    iw,rw = resolve(row.get("winner"),idx,aliases)
    pair = canonical_pair(ia,ib,iw)
    if not pair: return None, "unresolved_identity:"+ra+"|"+rb+"|"+rw
    a,b,y = pair
    swapped = ia != a
    post = {}
    for key,value in row.items():
        m = re.match(r"^(stat_.+)_([ab])$",key)
        if m:
            field,side=m.groups()
            if swapped: side = "b" if side=="a" else "a"
            post["postmatch_"+field+"_"+side] = clean(value) or None
    winner_is_a = iw == a
    mto_w, mto_l = clean(row.get("winner_mto")), clean(row.get("loser_mto"))
    post["postmatch_mto_a"] = mto_w if winner_is_a else mto_l
    post["postmatch_mto_b"] = mto_l if winner_is_a else mto_w
    tour_label=clean(row.get("tour")).casefold()
    level="CHALLENGER" if "challenger" in tour_label else ("WTA_125" if "125" in tour_label else tour+"_TOUR")
    return ({
        "tour":tour,"competition_level":level,"match_date":clean(row.get("match_date")),
        "tournament_id":None,"tournament_name":clean(row.get("tournament")),
        "surface":clean(row.get("surface")) or None,"indoor":None,"round":None,"best_of":None,
        "player_a_id":a,"player_b_id":b,"player_a_name":na if not swapped else nb,
        "player_b_name":nb if not swapped else na,"target_a_win":y,"score":clean(row.get("score")),
        "result_type":clean(row.get("result_type")) or "unknown","duration_minutes":number(row.get("duration")),
        "source_format":"new_archive_v1","source_file":path.relative_to(ROOT).as_posix(),
        "source_row":rownum,"has_advanced_stats":any(clean(v) for k,v in post.items() if not k.startswith("postmatch_mto_")),
        "has_mto":any(number(v) is not None and number(v) > 0 for v in (mto_w,mto_l)),
        "has_duration":bool(clean(row.get("duration"))),"has_prematch_odds":False,
        "stats_completeness":"advanced" if post else "result_only",
        "odds_a":None,"odds_b":None,**post,
    },None)

def ranking_names(tour):
    path = ROOT / "data" / "rankings" / tour.lower() / "latest.json"
    if not path.exists(): return []
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        return [clean(p.get("name")) for p in payload.get("players", []) if clean(p.get("name"))]
    except (OSError, ValueError, TypeError):
        return []


def initial_surname_suggestions(name, tour, idx, ranked_names):
    """Suggest, never auto-accept, an initial+surname match cross-checked to legacy IDs."""
    key = norm_name(name)
    tokens = key.split()
    if len(tokens) < 2 or len(tokens[0]) != 1:
        return []
    surname_tokens = tokens[1:]
    suggestions = []
    for candidate in ranked_names:
        parts = norm_name(candidate).split()
        if len(parts) < 2 or parts[1:] != surname_tokens or not parts[0].startswith(tokens[0]):
            continue
        ids = idx.get(norm_name(candidate), set())
        if len(ids) == 1:
            suggestions.append({"player_name": candidate, "archive_player_id": next(iter(ids))})
        elif len(ids) > 1:
            suggestions.append({"player_name": candidate, "archive_player_ids": sorted(ids), "ambiguous_archive_identity": True})
    return suggestions


def normalize_all(identity_connection=None):
    aliases=load_aliases()
    records,rejects,suggestions=[],[],[]
    for tour,folders in LEGACY.items():
        for folder in folders:
            d=ROOT/"archiwum"/folder
            if not d.exists(): continue
            for p in sorted(d.glob("*.csv")):
                for n,row in enumerate(read_rows(p),2):
                    rec,reason=legacy(row,tour,folder,p,n)
                    if rec: records.append(rec)
                    else: rejects.append({"source_file":p.relative_to(ROOT).as_posix(),"source_row":n,"reason":reason})
    for tour,rel in NEW.items():
        idx = identity_index(tour)
        if identity_connection is not None:
            from src.prediction_v2.identity import load_neon_identity_index, merge_identity_indexes
            idx = merge_identity_indexes(idx, load_neon_identity_index(identity_connection, tour))
        ranked = ranking_names(tour)
        p=ROOT/rel
        if not p.exists(): continue
        for n,row in enumerate(read_rows(p),2):
            rec,reason=new(row,tour,p,n,idx,aliases)
            if rec:
                records.append(rec)
            else:
                rejects.append({"source_file":rel,"source_row":n,"reason":reason,
                                "tour":tour,"player_a_name":clean(row.get("player_a")),
                                "player_b_name":clean(row.get("player_b")),
                                "winner_name":clean(row.get("winner"))})
                if str(reason).startswith("unresolved_identity"):
                    for role in ("player_a","player_b","winner"):
                        observed = clean(row.get(role))
                        resolved_id, resolution = resolve(observed,idx,aliases)
                        if resolved_id is None:
                            candidates = initial_surname_suggestions(observed,tour,idx,ranked)
                            suggestions.append({
                                "tour":tour,"source_file":rel,"source_row":n,
                                "observed_name":observed,"normalized_name":norm_name(observed),
                                "resolution":resolution,"candidate_count":len(candidates),
                                "candidates":json.dumps(candidates,ensure_ascii=False),
                                "auto_linked":False,
                            })
    deduplicated = {}
    for suggestion in suggestions:
        key = (suggestion["tour"], suggestion["normalized_name"])
        deduplicated.setdefault(key, suggestion)
    return records,rejects,list(deduplicated.values())


def write_outputs(records,rejects,suggestions=None,out_dir=None):
    out=Path(out_dir) if out_dir else ROOT/"training"/"ml_v2"
    out.mkdir(parents=True,exist_ok=True)
    fields=sorted({k for r in records for k in r})
    with (out/"unified_matches.csv").open("w",encoding="utf-8",newline="") as f:
        w=csv.DictWriter(f,fieldnames=fields); w.writeheader(); w.writerows(records)
    reject_fields=("source_file","source_row","reason","tour","player_a_name","player_b_name","winner_name")
    with (out/"rejected_rows.csv").open("w",encoding="utf-8",newline="") as f:
        w=csv.DictWriter(f,fieldnames=reject_fields); w.writeheader(); w.writerows(rejects)
    suggestion_fields=("tour","source_file","source_row","observed_name","normalized_name","resolution","candidate_count","candidates","auto_linked")
    with (out/"identity_suggestions.csv").open("w",encoding="utf-8",newline="") as f:
        w=csv.DictWriter(f,fieldnames=suggestion_fields); w.writeheader(); w.writerows(suggestions or [])
    report={"schema_version":"1.0.0","accepted_rows":len(records),"rejected_rows":len(rejects),
      "by_tour":{t:sum(r["tour"]==t for r in records) for t in ("ATP","WTA")},
      "by_source_format":{s:sum(r["source_format"]==s for r in records) for s in ("legacy_sackmann","new_archive_v1")},
      "unresolved_new_rows":sum(str(r["reason"]).startswith("unresolved_identity") for r in rejects),
      "identity_suggestions":len(suggestions or []),
      "identity_suggestions_with_unique_candidate":sum(r["candidate_count"]=="1" or r["candidate_count"]==1 for r in (suggestions or [])),
      "prematch_odds_rows":sum(bool(r.get("has_prematch_odds")) for r in records),
      "note":"Initial/surname suggestions are review-only. Outcome-oriented winner_odds/loser_odds are excluded. Model training is a separate workflow step."}
    (out/"qa_report.json").write_text(json.dumps(report,indent=2),encoding="utf-8")
    return report
