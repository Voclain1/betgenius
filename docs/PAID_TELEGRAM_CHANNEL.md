# Paid Telegram channel — setup & protection

Private channel for active VIP/Premium. Invite link: server env
`PAID_TELEGRAM_INVITE_URL` (never in repo/public pages). Posting target:
server env `PAID_TELEGRAM_CHANNEL_ID` (numeric `-100...`, bot must be admin;
unset = paid posting off; must differ from free `TELEGRAM_CHANNEL_ID`).
Both preserved across deploys by `deploy/ops/merge-rollout-env.py`.

## Branding (preview + explicit approval, target "paid")
- setTitle: `BetGenius VIP & Premium`
- setDescription: branded text in `src/lib/paidTelegram.ts`
- setPhoto: BetGenius logo (renderLogoPng)
- Paid send/sendPhoto carry `protect_content=true` (no forward/save).

## Check (read-only, sends nothing)
`GET /api/telegram/commands?check=paid-channel` with control auth returns
getChat assessment: isChannel, protectedContent, title/description match,
hasPhoto, plus manual steps still needed.

## Manual settings Bot API cannot set — Voclain in Telegram app
1. Channel settings > Restrict saving content: ON. Blocks forwarding and
   saving; screenshots blocked on Android, not guaranteed iOS/desktop —
   no setting makes screenshots impossible everywhere.
2. Invite links > Request admin approval: ON, so link holders cannot
   self-join; approve only active paid subscribers.
3. Bot as admin with post/edit/delete; remove expired subscribers manually
   until expiry automation exists.
4. Never post Premium-only picks expecting VIP exclusion inside one shared
   channel — everyone in channel sees everything posted there.

## Daily paid picks post (Gold/Silver/Bronze only)
Builder: `src/lib/paidTelegramDaily.ts` (`buildPaidTelegramDaily`) -> card
template `paid`, caption, counts. Platinum excluded by construction and
rejected at the commands route; paid card only to target `paid`, paid
channel photos only `paid` template, protect_content on. One pick per
match, kickoff ahead only, odds shown when real, zero picks = no post.
Channel carries the VIP Gold/Silver/Bronze card only. Premium exclusive
(Platinum) picks stay on the dashboard: caption, dashboard, payment
confirmation, receipt and daily email all tell Premium members to log in
daily to take them; they are never posted to Telegram, so VIP members
never see Premium-only picks. Suggested 11:15 Africa/Lagos. First posts exact preview + Voclain approval;
standing approval only after template approval. Check:
`npm run check:paid-telegram-daily`.

## Member prompts (dashboard + payment return)
Free accounts get a half-sheet for the public channel once after signup,
plus at most one reminder seven days later (`src/lib/telegramPrompt.ts`).
Paid members get a full-screen prompt on the verified payment-return
page and a persistent dashboard banner until they confirm "I've joined".
There is no per-member single-use invite: no invite creation, storage or
join record exists, so every paid surface reuses the one shared,
approval-gated `PAID_TELEGRAM_INVITE_URL`, server-gated to active paid
access only. "Joined" is therefore the member's own confirmation stored
on their device, and a Join click alone never clears the banner. Single-
use approval invites would need Bot API invite creation per member,
storage, and revocation on lapse/refund — a separate build.
