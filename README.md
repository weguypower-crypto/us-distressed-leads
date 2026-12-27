# US distressed-property leads (free, public data only)

Daily job on GitHub Actions that pulls **public US open-data** on distressed property,
scores each record, and writes `data/leads.csv` + `data/report.txt`. No paid API, no
login, no scraping of any paid product.

## Sources (all free, keyless)

| Source | Dataset | What it gives |
|---|---|---|
| Baton Rouge, LA - adjudicated property | `data.brla.gov` `a4h4-zi7e` | owner of record, owner mailing address, assessed value, address |
| New Orleans, LA - sheriff sales | `data.nola.gov` `d52w-8nva` | property address, defendant, sale date, amount |
| Norfolk, VA - delinquent property tax | `data.norfolk.gov` `7qie-z5gv` | owner name, address, total owed |
| Chicago, IL - building violations | `data.cityofchicago.org` `22u3-xenr` | address, violation date, lat/long |
| Facebook Marketplace (optional) | Apify actor `dtrungtin/facebook-marketplace-search` | fixer/needs-work listings, run only if `APIFY_TOKEN` is set |

## Scoring

Rules-based, deterministic, no AI key needed:

- signal base: adjudicated 40, sheriff sale 35, delinquent tax 25, Facebook listing 20, code violation 15
- +20 if amount >= $5,000, +10 if >= $1,000
- +15 if the record is <= 90 days old, +5 if <= 365 days
- +10 if the owner name looks like an entity (LLC / INC / CORP / HOLDINGS)
- +5 if the record has coordinates
- HOT >= 65, WARM >= 40, else COLD

## Contacts

- Owner of record and, where the source publishes it, the **owner mailing address** (direct mail channel).
- No public phone or email exists in any of these sources. That needs a paid skip-trace; not used here.
- Probate heir/executor names would need the probate filing itself; county probate indexes are not freely machine-readable at scale.

## Secrets (optional)

- `APIFY_TOKEN` - his own free Apify account. Without it the Facebook stage is skipped and logged as skipped.
  Per-run spend is capped at $0.50 and 10 items per search URL.
- `GEMINI_API_KEY` - reserved for AI verdicts; unused by the current rules-only scoring.

## Run locally

```bash
python3 pipeline.py
```

Writes `data/leads.csv` (400 rows max, highest score first) and `data/report.txt` (Malayalam summary).

## Google Sheet

Point a tab at the raw CSV with `=IMPORTDATA("https://raw.githubusercontent.com/weguypower-crypto/us-distressed-leads/main/data/leads.csv")`.
