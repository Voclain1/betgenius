# BetGenius Telegram control v2

## What this delivers

A narrow, owner-secret-protected HTTP command interface for the configured Telegram channel:
- preview and explicitly confirm text publishing;
- edit, delete, pin and unpin a known message;
- inspect command history for bot-managed actions;
- immutable preview payload hashes, 15-minute expiry, idempotency keys and durable Prisma records;
- ambiguous Telegram delivery is marked UNKNOWN and is never automatically retried.

The API destination is always the server-side `TELEGRAM_CHANNEL_ID`. Requests cannot supply or override a chat ID. The bot token is server-only.

Telegram's Bot API does not expose a general get-channel-history method. The history endpoint therefore reports only commands recorded by this application; it cannot enumerate older posts made manually or by other bots.

## Required server configuration

Set these in the existing private `telegram.env` file (never commit them):
- `TELEGRAM_BOT_TOKEN`: existing BotFather token.
- `TELEGRAM_CHANNEL_ID`: numeric ID of the intended channel. Before enabling public publishing, set this to the original BetGenius channel ID and verify the bot is an administrator with only the permissions it needs.
- `TELEGRAM_CONTROL_ENABLED=true`.
- `TELEGRAM_CONTROL_API_KEY`: generate a random secret of at least 40 characters (for example, `openssl rand -hex 32`). Never paste it into GitHub, a normal chat, or logs.

The control API remains disabled unless the enable flag is exactly `true`. Do not enable it until the production channel ID and secret have been verified.

## HTTP flow

Base URL: `https://www.betgenius.ng/api/telegram/commands`

All requests require `Authorization: Bearer <TELEGRAM_CONTROL_API_KEY>`.

1. Preview: POST `/api/telegram/commands` with an action, UUID idempotencyKey, and text and/or messageId. The server stores an immutable preview and returns commandId + payloadHash. Preview does not contact Telegram.
2. Approval/execution: POST `/api/telegram/commands/approve` with commandId, payloadHash and `confirm: true`. This is the explicit approval step. A preview can be executed only once and expires after 15 minutes.
3. History: GET `/api/telegram/commands?limit=20` (limit is capped at 50).

Supported actions: `send`, `edit`, `delete`, `pin`, `unpin`. Sending/editing text uses Telegram's plain-text mode; HTML/Markdown parsing is deliberately not enabled in this first version.

## ChatGPT Actions

Import `docs/telegram-control.openapi.yaml` into a private Custom GPT Action and configure HTTP Bearer authentication using the control API key. Keep the GPT private. The action definition intentionally separates preview from approval; the user must explicitly approve the exact preview before the approval operation is called.

## Deployment notes

The Prisma model is additive. Run the repository's approved schema deployment process after merge; do not run `prisma db push` against production without the normal backup/rehearsal gate. The application build runs Prisma generation and the repository schema-sync check.

Scheduling, image/media upload, channel branding changes (title/photo/description), and full historical channel retrieval are not part of this first safe command API. Add them as separate scoped capabilities after this path is deployed and verified.
