#!/usr/bin/env python3
"""
US distressed / off-market property leads - free public data only.

Sources (all open-data portals, no key, no login, no paid tier):
  1. Baton Rouge, LA  - Adjudicated Property (state-owned after tax sale)
  2. New Orleans, LA  - Sheriff Sales, lien foreclosures
  3. Norfolk, VA      - Delinquent property taxes
  4. Chicago, IL      - Open building violations (recent, serious codes)

Writes data/leads.csv (scored) and data/report.txt (Malayalam summary).
Nothing is scraped from any paid product. Standard library only.
"""
import csv, json, os, sys, urllib.parse, urllib.request
from datetime import datetime, timezone, timedelta

OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")
UA = {"User-Agent": "distressed-leads/1.0 (public open-data research)"}
NOW = datetime.now(timezone.utc)


def socrata(domain, dataset, params, timeout=60):
    q = urllib.parse.urlencode(params, safe="$:,'")
    url = "https://%s/resource/%s.json?%s" % (domain, dataset, q)
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8", "replace"))


def money(v):
    try:
        return float(str(v).replace("$", "").replace(",", "").strip() or 0)
    except Exception:
        return 0.0


def days_since(s):
    if not s or str(s).startswith("1900") or str(s).lower() == "null":
        return None
    try:
        d = datetime.fromisoformat(str(s).replace("Z", "+00:00"))
        if d.tzinfo is None:
            d = d.replace(tzinfo=timezone.utc)
        return (NOW - d).days
    except Exception:
        return None


def score(signal, amount, age_days, owner, has_geo):
    base = {"adjudicated": 40, "sheriff_sale": 35, "delinquent_tax": 25,
            "code_violation": 15, "fb_marketplace": 20}[signal]
    if amount >= 5000:
        base += 20
    elif amount >= 1000:
        base += 10
    if age_days is not None:
        if age_days <= 90:
            base += 15
        elif age_days <= 365:
            base += 5
    o = (owner or "").upper()
    if any(t in o for t in (" LLC", "LLC", " INC", "INC", "CORP", "HOLDINGS", "PROPERTIES")):
        base += 10
    if has_geo:
        base += 5
    base = min(base, 100)
    verdict = "HOT" if base >= 65 else ("WARM" if base >= 40 else "COLD")
    return base, verdict


rows = []
stats = []


WHY = {
    "adjudicated": "Adjudicated to the state after unpaid tax sale",
    "sheriff_sale": "Lien foreclosure / sheriff sale case",
    "delinquent_tax": "Delinquent property tax on the books",
    "code_violation": "Open building violation",
    "fb_marketplace": "Facebook Marketplace listing for a fixer/needs-work property",
}


def add(signal, address, city, state, zipc, owner, amount, when, source, url, geo=False, mailing=""):
    if not (address or "").strip():
        return
    age = days_since(when) if when else None
    sc, verdict = score(signal, amount, age, owner, geo)
    rows.append({
        "score": sc, "verdict": verdict, "signal": signal,
        "address": (address or "").strip(), "city": city, "state": state, "zip": zipc or "",
        "owner": (owner or "").strip(), "amount": round(amount, 2),
        "date": (str(when) or "")[:10], "source": source, "source_url": url,
        "why": WHY[signal] + ((" - $%d" % amount) if amount else "") + ((" - " + str(when)[:10]) if when else ""),
        "owner_mailing": mailing,
        "contact_note": ("Owner of record + public mailing address (direct mail). No public phone or email." if (owner and mailing)
                         else ("Owner of record only. No public phone or email." if owner
                               else "No owner named in this source.")),
    })


def run_source(name, fn):
    try:
        n = fn()
        stats.append((name, "OK", n))
    except Exception as e:
        stats.append((name, "FAILED: %s" % e.__class__.__name__, 0))


def baton_rouge():
    d = socrata("data.brla.gov", "a4h4-zi7e",
                {"$limit": 300, "$order": "tax_roll_year DESC"})
    for r in d:
        geo = bool(r.get("geolocation"))
        add("adjudicated", r.get("physadd"), "Baton Rouge", "LA", r.get("zip_code"),
            r.get("owner"), money(r.get("sum_fair_m")), r.get("tax_roll_year"),
            "Baton Rouge adjudicated property", "https://data.brla.gov/d/a4h4-zi7e", geo,
            (", ".join([x for x in [r.get("ownadd"), r.get("owncity")] if x])).strip())
    return len(d)


def new_orleans():
    d = socrata("data.nola.gov", "d52w-8nva",
                {"$limit": 300, "$order": "saledate DESC"})
    for r in d:
        add("sheriff_sale", r.get("propertyaddress"), "New Orleans", "LA", "",
            r.get("defendant"), money(r.get("saleamount")), r.get("saledate"),
            "New Orleans sheriff sale", "https://data.nola.gov/d/d52w-8nva")
    return len(d)


def norfolk():
    d = socrata("data.norfolk.gov", "7qie-z5gv",
                {"$limit": 2000, "$order": "bwtaxyear DESC"})
    agg = {}
    for r in d:
        acct = r.get("account") or r.get("biitem")
        a = agg.setdefault(acct, {"addr": r.get("address"), "owner": r.get("owner_name"),
                                  "total": 0.0, "year": r.get("bwtaxyear")})
        a["total"] += money(r.get("total"))
    for a in agg.values():
        add("delinquent_tax", a["addr"], "Norfolk", "VA", "", a["owner"], a["total"], a["year"],
            "Norfolk delinquent property tax", "https://data.norfolk.gov/d/7qie-z5gv")
    return len(agg)


def chicago():
    since = (NOW - timedelta(days=540)).strftime("%Y-%m-%dT00:00:00")
    d = socrata("data.cityofchicago.org", "22u3-xenr",
                {"$limit": 300, "$order": "violation_date DESC",
                 "$where": "violation_date > '%s'" % since})
    for r in d:
        add("code_violation", r.get("address"), "Chicago", "IL", "",
            "", 0, r.get("violation_date"),
            "Chicago open building violation", "https://data.cityofchicago.org/d/22u3-xenr",
            bool(r.get("latitude")))
    return len(d)



# --- Optional: Facebook Marketplace via Apify (his own free Apify credit) ---------
# Runs only when APIFY_TOKEN is set (GitHub Actions secret). Hard-capped per run so a
# daily job can never burn more than a small slice of the free monthly credit.
APIFY_TOKEN = os.environ.get("APIFY_TOKEN", "").strip()
APIFY_ACTOR = "dtrungtin~facebook-marketplace-search"
APIFY_TARGETS = [
    ("https://www.facebook.com/marketplace/batonrouge/search/?query=fixer%20upper", "Baton Rouge", "LA"),
    ("https://www.facebook.com/marketplace/neworleans/search/?query=needs%20work", "New Orleans", "LA"),
]
APIFY_MAX_ITEMS = 10
APIFY_MAX_USD = 0.50  # per run ceiling


def apify_facebook():
    if not APIFY_TOKEN:
        raise RuntimeError("no APIFY_TOKEN")
    payload = {
        "startUrls": [{"url": u} for u, _, _ in APIFY_TARGETS],
        "maxItems": APIFY_MAX_ITEMS,
        "countryCode": "US",
    }
    url = ("https://api.apify.com/v2/acts/%s/run-sync-get-dataset-items"
           "?token=%s&timeout=180&maxTotalChargeUsd=%s" % (APIFY_ACTOR, APIFY_TOKEN, APIFY_MAX_USD))
    req = urllib.request.Request(url, data=json.dumps(payload).encode(),
                                 headers={**UA, "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=240) as r:
        items = json.loads(r.read().decode("utf-8", "replace"))
    if isinstance(items, dict):
        items = items.get("items") or []
    n = 0
    for it in items:
        title = it.get("title") or it.get("name") or ""
        loc = it.get("location") or ""
        city = loc.split(",")[0].strip() if loc else "Facebook Marketplace"
        link = it.get("url") or it.get("link") or ""
        price = money(it.get("price"))
        if not title:
            continue
        add("fb_marketplace", title, city, "LA" if "LA" in loc else "", "",
            it.get("sellerName") or it.get("seller") or "", price, "",
            "Facebook Marketplace", link)
        n += 1
    return n

# --- Public business contacts from OpenStreetMap (Overpass API) ------------------
# Free, keyless, no login. Phone numbers are published in the map data itself, so
# every row carries its OSM node id as the source. Low frequency: one query per city.
OVERPASS = "https://overpass-api.de/api/interpreter"
OSM_CITIES = [
    ("Thiruvananthapuram", 8.45, 76.85, 8.60, 77.05),
    ("Kollam", 8.83, 76.50, 8.95, 76.65),
]
OSM_LIMIT = 300


def overpass_places(bbox):
    s, w, n, e = bbox
    q = ('[out:json][timeout:30];node["phone"](%s,%s,%s,%s);out tags %d;'
         % (s, w, n, e, OSM_LIMIT))
    req = urllib.request.Request(
        OVERPASS, data=urllib.parse.urlencode({"data": q}).encode(),
        headers={**UA, "Accept": "application/json",
                 "Content-Type": "application/x-www-form-urlencoded"})
    with urllib.request.urlopen(req, timeout=90) as r:
        return json.loads(r.read().decode("utf-8", "replace")).get("elements", [])


def business_contacts():
    rows = []
    for city, s, w, n, e in OSM_CITIES:
        for el in overpass_places((s, w, n, e)):
            t = el.get("tags") or {}
            phone = (t.get("phone") or t.get("contact:phone") or "").strip()
            name = (t.get("name") or "").strip()
            if not phone or not name:
                continue
            street = " ".join(x for x in [t.get("addr:housenumber"), t.get("addr:street")] if x)
            rows.append({
                "name": name,
                "category": t.get("shop") or t.get("amenity") or t.get("office") or t.get("tourism") or "",
                "phone": phone,
                "street": street,
                "city": city,
                "website": (t.get("website") or t.get("contact:website") or "").strip(),
                "has_website": "yes" if (t.get("website") or t.get("contact:website")) else "no",
                "source_url": "https://www.openstreetmap.org/%s/%s" % (el.get("type", "node"), el.get("id")),
            })
    return rows


run_source("Baton Rouge adjudicated", baton_rouge)
run_source("New Orleans sheriff sale", new_orleans)
run_source("Norfolk delinquent tax", norfolk)
run_source("Chicago violations", chicago)
try:
    biz = business_contacts()
    stats.append(("OSM business phones", "OK", len(biz)))
except Exception as e:
    biz = []
    stats.append(("OSM business phones", "FAILED: %s" % e.__class__.__name__, 0))

if APIFY_TOKEN:
    run_source("Facebook Marketplace (Apify free credit)", apify_facebook)
else:
    stats.append(("Facebook Marketplace (Apify)", "SKIPPED: no APIFY_TOKEN secret", 0))

# de-duplicate on address+signal, keep best score
best = {}
for r in rows:
    k = (r["address"].upper(), r["signal"])
    if k not in best or r["score"] > best[k]["score"]:
        best[k] = r
rows = sorted(best.values(), key=lambda r: -r["score"])[:400]

os.makedirs(OUT_DIR, exist_ok=True)
cols = ["score", "verdict", "signal", "address", "city", "state", "zip", "owner",
        "amount", "date", "why", "owner_mailing", "contact_note", "source", "source_url"]
with open(os.path.join(OUT_DIR, "leads.csv"), "w", newline="", encoding="utf-8") as f:
    w = csv.DictWriter(f, fieldnames=cols)
    w.writeheader()
    for r in rows:
        w.writerow(r)

# business contact list (separate file, different product: website/app selling)
bcols = ["name", "category", "phone", "street", "city", "website", "has_website", "source_url"]
with open(os.path.join(OUT_DIR, "business_leads.csv"), "w", newline="", encoding="utf-8") as f:
    w = csv.DictWriter(f, fieldnames=bcols)
    w.writeheader()
    for r in biz:
        w.writerow(r)
noweb = sum(1 for r in biz if r["has_website"] == "no")

hot = sum(1 for r in rows if r["verdict"] == "HOT")
warm = sum(1 for r in rows if r["verdict"] == "WARM")
ok = [s for s in stats if s[1] == "OK"]
bad = [s for s in stats if s[1] != "OK"]

lines = []
lines.append("US distressed property leads - %s" % NOW.strftime("%d %b %Y"))
lines.append("")
lines.append("Aake %d property kandu. HOT %d, WARM %d." % (len(rows), hot, warm))
lines.append("")
for name, st, n in stats:
    tag = "work aayi" if st == "OK" else st
    lines.append("%s: %s (%d rows)" % (name, tag, n))
lines.append("")
if hot:
    lines.append("Ithil ninnu first 3 HOT:")
    for r in [x for x in rows if x["verdict"] == "HOT"][:3]:
        lines.append("- %s, %s %s - %s" % (r["address"], r["city"], r["state"], r["signal"]))
lines.append("")
lines.append("Business contacts (OSM): %d phone numbers, %d without a website - data/business_leads.csv" % (len(biz), noweb))
lines.append("Sheet: data/leads.csv (athu thanne Google Sheet-il varum).")
lines.append("Contact: owner name okke public record-il ninnu kittum; phone/email free aayi kittilla (athinu paid skip-trace venam). Owner mailing address ulla rows-il direct mail cheyyan pattum.")
lines.append("Probate records free aayi machine-readable alla - athu kond tax sale, sheriff sale, adjudicated property, building violation aanu upayogichathu.")
report = "\n".join(lines)
with open(os.path.join(OUT_DIR, "report.txt"), "w", encoding="utf-8") as f:
    f.write(report + "\n")

print(report)
print("\nSOURCES:", stats)
print("rows:", len(rows), "hot:", hot, "warm:", warm)
