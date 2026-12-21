"use client";

import { useState } from "react";
import type { ProviderInfo, ProviderTestResult } from "@/lib/ai/providerTest";

/**
 * Provider chain panel for /admin/generation: who is configured, in what
 * order, which model each would call, how many jobs each answered in the
 * last 7 days, and a Test button making one tiny real call per provider.
 */
export function ProviderTestPanel({
  providers,
  answered7d,
}: {
  providers: ProviderInfo[];
  answered7d: Record<string, number>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, ProviderTestResult>>({});

  async function test(name: string) {
    setBusy(name);
    try {
      const res = await fetch("/api/admin/provider-test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: name }),
      });
      const data = (await res.json().catch(() => null)) as ProviderTestResult | { error?: string } | null;
      const result: ProviderTestResult =
        data && "ok" in data
          ? data
          : { provider: name, ok: false, model: null, latencyMs: null, usage: null, error: data?.error ?? `Request failed (${res.status})`, cooldownSeconds: 0 };
      setResults((r) => ({ ...r, [name]: result }));
    } catch {
      setResults((r) => ({
        ...r,
        [name]: { provider: name, ok: false, model: null, latencyMs: null, usage: null, error: "Network error — test did not run.", cooldownSeconds: 0 },
      }));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="card space-y-3">
      <div>
        <h2 className="text-sm font-semibold">Providers</h2>
        <p className="text-xs text-gray-500">
          Generation chain order. Test makes one tiny real call to that provider only — no pick is created.
        </p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-[11px] uppercase text-gray-500">
            <tr>
              <th className="py-1.5 pr-3">#</th>
              <th className="py-1.5 pr-3">Provider</th>
              <th className="py-1.5 pr-3">Model</th>
              <th className="py-1.5 pr-3">Configured</th>
              <th className="py-1.5 pr-3 text-right">Answered 7d</th>
              <th className="py-1.5 pr-3">Test</th>
              <th className="py-1.5">Result</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-brand-border">
            {providers.map((p) => {
              const r = results[p.name];
              return (
                <tr key={p.name}>
                  <td className="py-2 pr-3 tabular-nums text-gray-400">{p.position}</td>
                  <td className="py-2 pr-3">{p.label}</td>
                  <td className="py-2 pr-3 text-gray-400">{p.model}</td>
                  <td className="py-2 pr-3">{p.configured ? "Yes" : <span className="text-red-300">No key</span>}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{answered7d[p.name] ?? 0}</td>
                  <td className="py-2 pr-3">
                    <button
                      type="button"
                      disabled={!p.configured || busy !== null}
                      onClick={() => test(p.name)}
                      className="rounded-md bg-brand px-3 py-1 text-xs font-semibold text-black disabled:opacity-40"
                    >
                      {busy === p.name ? "Testing…" : "Test"}
                    </button>
                  </td>
                  <td className="py-2 text-xs">
                    {!r ? (
                      <span className="text-gray-500">Not tested</span>
                    ) : r.ok ? (
                      <span className="text-brand">
                        OK · {r.model} · {r.latencyMs}ms
                        {r.usage?.totalTokens != null ? ` · ${r.usage.totalTokens} tokens` : ""}
                      </span>
                    ) : (
                      <span className="text-red-300">
                        Failed{r.latencyMs != null ? ` · ${r.latencyMs}ms` : ""} — {r.error}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
