# leads-app — Appwrite schema and permission matrix

Project `6b3098ee0034940b827e`, endpoint `https://nyc.cloud.appwrite.io/v1` (NYC).
Free plan: **2 of 2 projects used — do not create a third project.**

Auth: email OTP only (`account.createEmailToken` → `account.createSession`). No passwords stored or shared.

## Roles

| role | set where | sees |
|---|---|---|
| `owner` | `profiles.role` for his user id, set once by hand in the console | every lead, every staff member, every ledger row, settings |
| `staff` | `profiles.role` on invite | only leads where `leads.assigneeId == their user id` |
| `pending` | default on signup | nothing until he assigns a role in Team |

## Collections

### 1. `profiles` (one document per user id)
| field | type | notes |
|---|---|---|
| userId | string | = Appwrite user id, document id is the same value |
| name | string | typed at signup |
| email | string | from auth |
| role | string | `pending` / `staff` / `owner` |
| staffRole | string | `caller` / `listing` / `full` (staff only) |
| active | boolean | paused staff cannot write |
| referralCode | string | unique, generated on create |
| referredBy | string | userId of referrer, empty if none |
| referralSince | integer | month index when they joined (referral window start) |
| teamLeadOf | string[] | userIds of staff they brought in |
| createdAt | integer | epoch ms |

Permissions: **read** = user:userId (own document) + owner's user id; **create** = users (own document only, id = own user id); **update** = owner's user id only (a staff member never edits their own role or commission); **delete** = none.

### 2. `leads` (mirror of the pipeline's scored rows + assignment)
| field | type | notes |
|---|---|---|
| leadKey | string | `address|signal`, same key the pipeline uses |
| address, city, state, zip, owner, ownerMailing, signal, source, sourceUrl, why | string | copied from data/leads.csv |
| score | integer | pipeline score |
| verdict | string | HOT / WARM / COLD |
| amount | float | recorded amount |
| recordDate | string | date from the public record |
| assigneeId | string | staff user id, empty = unassigned |
| status | string | `new` / `assigned` / `contacted` / `interested` / `not_now` / `converted` |
| note | string | short note from staff |
| phones | array of objects | `{ number, addedBy, addedAt, verified: false }` — staff-entered only, never prefilled |
| convertedValue | float | amount actually received, entered by owner only |
| updatedAt | integer | epoch ms |

Permissions: **read** = owner + `assigneeId` (per-document, set at assignment time); **create/delete** = owner only (the pipeline sync runs as owner); **update** = owner (everything) and assignee (only `status`, `note`, `phones` — enforced in the app, since Appwrite permissions are document-level not field-level).

### 3. `ledger` (append-only money events)
| field | type | notes |
|---|---|---|
| userId | string | who earns |
| type | string | `commission` / `referral` / `referral_bonus` / `team_lead` / `top_performer` |
| saleLeadKey | string | which lead |
| pct | float | rate applied at the time |
| amount | float | computed amount |
| monthIndex | integer | for slab/ledger grouping |
| createdAt | integer | epoch ms |

Permissions: **read** = owner + the earning user (`userId`); **create** = owner only (computed on conversion); **update/delete** = none. Append-only is the point: a wrong entry is corrected by a new entry, never by editing history.

### 4. `payouts` (his approved payouts, ledger-only)
| field | type | notes |
|---|---|---|
| userId | string | paid to |
| amount | float | what he paid |
| method | string | `upi` / `paypal` / `cash` — recorded, never executed by the app |
| note | string | reference he types |
| paidAt | integer | epoch ms |

Permissions: **read** = owner only; **create** = owner only; **update/delete** = none. Staff never see payouts of others; they see only their own balance computed from `ledger`.

### 5. `settings` (single document, id `app`)
Slabs, referral ladder, top-performer and team-lead percentages, payment block (`upiId`, `upiName`, `upiConfirmed: false`, `qrImageUrl`), currency. Defaults from the rules he approved.
Permissions: **read** = any signed-in user (the staff view needs to show "next sale is worth X%"); **update** = owner only.

### 6. `payments` (matched money in, from the mail watchers)
| field | type | notes |
|---|---|---|
| source | string | `upi` / `paypal` |
| reference | string | UPI ref / PayPal txn id from the alert mail |
| amount | float | credited amount |
| leadKey | string | matched lead, empty until matched |
| matchedBy | string | `auto` / owner user id |
| receivedAt | integer | epoch ms |

Permissions: **read** = owner only; **create** = owner only (written by the Apps Script watcher using his own credentials, or by him); **update** = owner only.

## Hard rules encoded here
1. A staff member never sees another staff member's leads: `leads` read permission is per-document, granted to the assignee at assignment, and removed on reassignment.
2. No field anywhere lets a staff member enter payment details, and there is no payout action in the app. `payouts` is owner-only and records what he already paid.
3. A phone number is always `verified: false`, carries `addedBy` and `addedAt`, and is never prefilled from a source.
4. Commission is only created from a conversion with a matched payment (`payments.leadKey` set) — signup alone earns nothing.
5. Referral credit needs a real first conversion, no self-referral (`referrer.userId != earner.userId`), and stops after the configured window.
6. Roles and commission rates are owner-writable only; a staff member cannot raise their own percentage.

## Build order (console steps, verify each against this doc)
1. Auth: enable Email OTP; add the Cloudflare Pages domain (`leads-app.pages.dev`) as a web platform.
2. `settings` → 3. `profiles` → 4. `leads` → 5. `ledger` → 6. `payouts` → 7. `payments`.
8. Create his owner profile document by hand (role = owner), then invite the first staff member.
