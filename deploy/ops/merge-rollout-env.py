#!/usr/bin/env python3
"""Safely transfer only approved VPS activation flags across a deploy.

New app secrets/config still originate from PROD_ENV_FILE; only the
explicitly allowlisted runtime rollout flags come from the previous on-host
app.env. This prevents a future deployment from silently resetting a
controlled SHADOW test. No automatic promotion: missing previous flags
default OFF, even if the new incoming secret happens to say ON.

Usage: python3 merge-rollout-env.py /opt/betgenius/app.env /opt/betgenius/app.env.next
The incoming file is staged first and replaced atomically after validation.
"""
from __future__ import annotations

import os
import re
from pathlib import Path
import sys

MODES = {
    "EARLY_FIXTURE_MODE": {"off", "shadow", "on"},
    "EARLY_FREE_PUBLICATION_MODE": {"off", "shadow", "on"},
    "PREDICTION_REASSESSMENT_MODE": {"off", "shadow", "on"},
    # PR #235 market-quality flags. "on" for MARKET_SELECTION_MODE switches
    # published markets, so it is only ever preserved from the VPS, never
    # promoted from the incoming secret; missing values default to off.
    "MARKET_SELECTION_MODE": {"off", "shadow", "on"},
    "MARKET_QUALITY_RANKING": {"off", "on"},
    "FREE_TIER_NEUTRAL_BANDS": {"off", "on"},
    # Pre-prediction match pages (issue #237): off | noindex | on. Defaults off
    # and is never promoted by the incoming secret.
    "MATCH_PREVIEW_MODE": {"off", "noindex", "on"},
    # Enable only after the registered business-bank details have been validated.
    # Preserved on the VPS; never activated implicitly by an incoming secret.
    "BANK_TRANSFER_BUSINESS_VERIFIED": {"off", "on"},
    # Bachs cutover switches: preserved on the VPS, default off, never
    # promoted by an incoming secret. Enabling Bachs and disabling new
    # Paystack checkouts are separate, independently reversible decisions.
    "BACHS_CHECKOUT_ENABLED": {"off", "on"},
    # Bachs environment is a host cutover decision like the flags above:
    # preserved from the VPS so a deploy can never silently drop live back
    # to sandbox (or promote sandbox to live via the incoming secret).
    "BACHS_ENVIRONMENT": {"sandbox", "live"},
    "PAYSTACK_NEW_CHECKOUT_DISABLED": {"off", "on"},
    # Shadow odds capture/CLV measurement: preserved on VPS, default off.
    "ODDS_CAPTURE": {"off", "shadow"},
}


def flag_values(content: str, source: str) -> dict[str, str]:
    found: dict[str, str] = {}
    for line in content.splitlines():
        if "=" not in line:
            continue
        key, _, value = line.partition("=")
        if key not in MODES:
            continue
        if key in found:
            raise ValueError(f"Duplicate rollout flag in {source}: {key}")
        if value not in MODES[key]:
            raise ValueError(f"Invalid rollout flag in {source}: {key}")
        found[key] = value
    return found


# Private paid Telegram invite: a bearer secret set on the VPS (or in
# PROD_ENV_FILE). Preserve the on-host value across deploys so a release
# never silently drops the members channel; never print it.
PAID_TELEGRAM_INVITE_RE = re.compile(r"^https://t\.me/(\+[A-Za-z0-9_-]{8,}|joinchat/[A-Za-z0-9_-]{8,})$")


def paid_telegram_invite(content: str) -> str | None:
    values = [line.partition("=")[2].strip() for line in content.splitlines()
              if line.partition("=")[0] == "PAID_TELEGRAM_INVITE_URL"]
    valid = [v for v in values if PAID_TELEGRAM_INVITE_RE.match(v)]
    return valid[-1] if valid else None


def merge(previous: str, incoming: str) -> tuple[str, dict[str, str]]:
    previous_flags = flag_values(previous, "existing VPS configuration")
    flag_values(incoming, "incoming deployment configuration")

    # The VPS is the source of truth for flags that were explicitly activated.
    # A first-time installation (no previous app.env) fails safely OFF.
    defaults = {"BACHS_ENVIRONMENT": "sandbox"}
    chosen = {key: previous_flags.get(key, defaults.get(key, "off")) for key in MODES}
    kept_lines = [
        line for line in incoming.splitlines()
        if line.partition("=")[0] not in MODES
        and line.partition("=")[0] not in ("PAID_TELEGRAM_INVITE_URL", "PAID_TELEGRAM_CHANNEL_ID")
    ]
    kept_lines.extend(f"{key}={value}" for key, value in chosen.items())
    invite = paid_telegram_invite(previous) or paid_telegram_invite(incoming)
    if invite:
        kept_lines.append(f"PAID_TELEGRAM_INVITE_URL={invite}")
    # Paid channel id likewise preserved (numeric -100... only, never printed).
    ids = [line.partition("=")[2].strip() for src in (previous, incoming)
           for line in src.splitlines()
           if line.partition("=")[0] == "PAID_TELEGRAM_CHANNEL_ID"
           and re.fullmatch(r"-100\d{6,}", line.partition("=")[2].strip())]
    if ids:
        kept_lines.append(f"PAID_TELEGRAM_CHANNEL_ID={ids[0]}")
    return "\n".join(kept_lines) + "\n", chosen


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("Usage: merge-rollout-env.py CURRENT_APP_ENV STAGED_APP_ENV")
    current = Path(sys.argv[1])
    staged = Path(sys.argv[2])
    if not staged.is_file():
        raise SystemExit("Missing staged app.env — refusing deployment")
    previous = current.read_text(encoding="utf-8") if current.is_file() else ""
    incoming = staged.read_text(encoding="utf-8")
    try:
        merged, chosen = merge(previous, incoming)
    except ValueError as error:
        # Never log unrelated environment variables or secret values.
        raise SystemExit(f"Rollout flag validation failed: {error}") from None

    # Staged file is private and on the same filesystem as the destination.
    # os.replace is atomic: a validation failure never touches the live file.
    staged.write_text(merged, encoding="utf-8")
    staged.chmod(0o600)
    os.replace(staged, current)
    print("Preserved production rollout: " +
          ", ".join(f"{k}={v}" for k, v in chosen.items()))


if __name__ == "__main__":
    main()
