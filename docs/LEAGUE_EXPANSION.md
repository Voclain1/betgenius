# League expansion — selective shadow (28 Dec 2026)

Owner direction: qualified = good teams/matches, not league rank. New leagues
get no free pass: only fixtures involving a current top-4 club qualify
(standings-cached, min 5 played, fail closed without a table).

## Added now (festive-active, evidence-backed)
| League | Id | Tier | Evidence |
|---|---|---|---|
| Saudi Arabia Division 1 | 308 | FALLBACK | Owner-requested 28 Dec: quality fixtures missed paid scope (not catalogued at all). Plays through festive period. |
| Kenya FKF Premier League | 276 | DEEP_FALLBACK | 2026-11-13 probe INCLUDE, 6 bookmakers |
| Wales FAW Championship | 111 | DEEP_FALLBACK | Registry ADD, 8 bookmakers sampled |
| Scotland League One | 183 | DEEP_FALLBACK | Probe INCLUDE, 10 bookmakers, festive fixtures |
| Scotland League Two | 184 | DEEP_FALLBACK | Probe INCLUDE, 10 bookmakers, festive fixtures |
| Qatar Stars League | 305 | FALLBACK | Owner-requested 28 Dec. Id verified via API-Football mirrors (305-stars-league); top-4 only (Al Rayyan/Al Duhail/Al Sadd/Al Shamal at 12 rounds). Bookmaker depth not live-probed (no local provider key) — paid gate still demands 5+ books/fresh quote, so thin pricing fails closed. |
| Qatar Stars Cup | 959 | DEEP_FALLBACK | Owner-requested 28 Dec. Id 959 via provider-mirror endpoint; selective rule reads the Stars League (305) table, not the thin cup table. Same 5+ books gate. |

No API-Football starvation: nothing enters CORE/SECONDARY daily scan.
Discovery reuses existing by-date fallback sweeps and caps; odds warming
caps unchanged; paid metals reach FALLBACK/DEEP behind the identical gate
(5+ books, fresh quote, market/model floors). Rollback: remove ids from
GENERATION_TIERS (catalogue display stays harmless).

## Tier B — probe before inclusion (no ids invented)
Morocco Botola Pro, Tunisia Ligue 1, Australia A-League, Uruguay, Paraguay,
Bolivia, Tanzania, Thailand, Malaysia, Northern Ireland, Iceland,
Georgia, Slovenia, Canada, Costa Rica. One read-only probe batch: provider
id, odds/standings flags, bookmaker depth at 24h, scored-results sample.
Promotion only on books >=5 on >=80% of queued fixtures + shadow ROI/CLV >=0
(>=100 settled/league, >=300 for paid promotion). Winter-break leagues
(Azerbaijan/Wales top flight/Balkans/Baltics already DEEP selective) queue
for January return, not festive supply.
