"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";

/**
 * Copy + share controls for a member's invite link. The link itself is
 * rendered by the server page; this only handles the clipboard and the
 * share targets, so the page still reads correctly with no JavaScript.
 */
export function ReferralShare({ link, code }: { link: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const message = `Join BetGenius with my link and we both get extra days when you pay for VIP or Premium: ${link}`;
  const targets = [
    { label: "WhatsApp", href: `https://wa.me/?text=${encodeURIComponent(message)}` },
    { label: "X", href: `https://twitter.com/intent/tweet?text=${encodeURIComponent(message)}` },
    { label: "Telegram", href: `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(message)}` },
  ];

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      // Clipboard refused (permissions, old browser): the link is on the
      // page in full, selectable — nothing else to do.
      setCopied(false);
    }
  }

  return (
    <div className="min-w-0">
      <div className="flex min-w-0 flex-col gap-3 sm:flex-row">
        <div className="min-w-0 flex-1 break-all rounded-xl border border-brand-border bg-brand-bg px-4 py-3 font-mono text-sm font-semibold sm:text-base">
          {link}
        </div>
        <button
          type="button"
          onClick={copy}
          className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-brand px-5 py-3 text-sm font-black text-on-brand transition hover:opacity-90"
        >
          {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
          {copied ? "Copied" : "Copy link"}
        </button>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-gray-400">
        <span>
          Your code: <span className="font-mono font-semibold text-gray-200">{code}</span>
        </span>
        <span className="flex flex-wrap items-center gap-x-2">
          Share on
          {targets.map((target, i) => (
            <span key={target.label} className="flex items-center gap-x-2">
              {i > 0 && <span aria-hidden>·</span>}
              <a
                href={target.href}
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-brand hover:underline"
              >
                {target.label}
              </a>
            </span>
          ))}
        </span>
      </div>
    </div>
  );
}
