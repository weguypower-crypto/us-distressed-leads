# Data sources, licences and attribution

## OpenStreetMap (business contact rows) - ODbL

`data/business_leads.csv` is derived from **OpenStreetMap** data, obtained through the Overpass API.

- Data © OpenStreetMap contributors, licensed under the **Open Database Licence (ODbL) 1.0**.
- Licence text: https://opendatacommons.org/licenses/odbl/1-0/
- Attribution and usage requirements: https://www.openstreetmap.org/copyright

If you publish, redistribute or build on `business_leads.csv` (or anything derived from it), you must keep the attribution "© OpenStreetMap contributors" visible and share alike under the ODbL.

Each row also carries its `source_url`, pointing at the exact OpenStreetMap element (e.g. `https://www.openstreetmap.org/node/309629939`). That per-row link is good practice and lets anyone verify a phone number, but it does not replace the attribution line.

## US public records (property lead rows) - public domain / open data

`data/leads.csv` is built from US state, city and county open-data portals. These are public records published by government bodies:

| Source | Portal | Notes |
|---|---|---|
| Baton Rouge, LA - adjudicated property | data.brla.gov (`a4h4-zi7e`) | public record |
| New Orleans, LA - sheriff sales | data.nola.gov (`d52w-8nva`) | public record |
| Norfolk, VA - delinquent property tax | data.norfolk.gov (`7qie-z5gv`) | public record |
| Chicago, IL - building violations | data.cityofchicago.org (`22u3-xenr`) | public record |

Each row carries the portal URL in `source_url`. US government works are generally not subject to copyright (17 U.S.C. §105); the portals' own terms of use apply to their data and are respected here (low request volume, no redistribution of bulk datasets, attribution to the portal).

## What this repository does not use

No paid data products, no skip-trace services, no login-walled sources, and no scraping of any paid product.
