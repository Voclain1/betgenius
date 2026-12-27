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
