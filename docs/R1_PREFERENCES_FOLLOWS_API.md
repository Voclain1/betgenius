# R1 backend: preferences and follows

Scope: `PUT /api/preferences`, `/api/follows`. No schema change, no migration.
Saved picks, notifications, device controls and guest follow import are not touched.

## PUT /api/preferences

Body (all optional, `.strict()`): `timezone`, `preferredMarkets`, `teamIds`, `leagueIds`,
`onboarding` (`"complete" | "skip"`), and the new `expected`.

| Rule | Behaviour |
|---|---|
| Omitted field | Untouched. |
| Present list | Replaces the stored selection. `[]` clears that list only. `null` is a 400. |
| Nothing to write (`{}`, or `expected` alone) | 200 with the current state; **no `UserPreference` row is created**. |
| `onboarding: "complete"` | Records the first completion only; repeats keep the first timestamp. Lists are untouched unless sent. |
| `onboarding: "skip"` | Records the first skip only; a skip after completion is ignored. |
| Ids already followed | Kept without re-lookup, so one unresolvable legacy team cannot make every later save fail. |
| Ids being added | Looked up with `resolveTeams` / `resolveLeagues`; unknown → 400, nothing written. |
| Stored keys | Matched by provider id, not exact string, so a legacy `"0123"` row is the same follow as `123` (not duplicated, and removable). |

Writes are one transaction, serialised per user by a row lock on `UserPreference`.

### Stale edits (optional, backward compatible)

Today both tabs send the whole selection, so the second save silently reverts the first.
Send the selection you loaded as `expected`:

```json
{ "teamIds": [1, 2], "expected": { "teamIds": [1, 3] } }
```

- Checked per list **only for lists being written**; compared as sets.
- Mismatch → **409**, nothing written (not even other fields in the same request):

```json
{ "error": "…", "code": "STALE_PREFERENCES", "stale": ["teamIds"], "preferences": { /* current state */ } }
```

- No `expected` → last write wins, exactly as before. Old clients are unaffected.

### What the frontend needs to wire (Codex)

1. **Send only the lists that changed** in `PreferencesForm.save` (as PR #251 already does for onboarding).
   This alone removes most clobbering: a markets-only edit no longer rewrites a stale team list.
2. **Send `expected`** for each list it sends, taken from the last server state (`saved`, not the draft).
3. **On 409 `STALE_PREFERENCES`**: replace `saved` and the draft with `body.preferences`, show
   "Your preferences changed in another tab or device. Review and save again.", and do not retry automatically.
4. **After a 200, adopt `body.preferences`** as the new `saved` baseline instead of the local draft
   (`putPreferences` currently discards the body).
5. Preference lists above the caps (40 teams / 30 competitions) can exist from `/api/follows` (cap 300).
   Sending only changed lists keeps those users able to save a timezone or market change.

## /api/follows

- Every response, errors included, carries `cache-control: private, no-store`
  (`401`, `403`, `429` with `retry-after`, `400`, `409`, `500`, success).
- Gate unchanged and in the same order: session → origin (writes) → `follows:<userId>` 60/min.
  The 401 body now reads "Sign in to continue" (was "Unauthorized").
- `POST`: TEAM / LEAGUE keys must be positive integers ≤ 10,000,000 and resolve through the same lookups as
  preferences. The **canonical key** (no leading zeros) and the **canonical name** are stored; the client `label`
  is ignored for these two types. A legacy non-canonical row for the same id is rewritten to the canonical key.
  PREDICTION (published only) and CATEGORY behave as before, client label kept. Still `201` on a repeat; the body gains `created`.
- `DELETE`: not validated against the live catalogue. The exact stored key always matches, and for TEAM/LEAGUE so does any
  other spelling of the same id. The body gains `removed` (rows deleted).
- Cap of 300 and the 409 are unchanged; re-following something already followed is allowed at the cap.
