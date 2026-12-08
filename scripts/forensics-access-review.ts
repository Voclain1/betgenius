/**
 * READ-ONLY access review: who holds privileged roles, who got paid access
 * without paying, which signups look scripted, and what changed in admin.
 *
 * Built to answer "have we been compromised?" from the database alone. It
 * cannot prove a breach and cannot prove there was none; it lists the things
 * worth a human's eyes, with timestamps, so they can be compared with what
 * the owner remembers doing.
 *
 * PRINTS REAL EMAIL ADDRESSES. Run it on your own machine and read it there.
 * Do NOT run it in GitHub Actions: this repository is public, so a workflow
 * log is public too. Do not paste its output into a public issue or PR.
 *
 *   REQUIRE_READ_ONLY=1 DATABASE_URL=<read-only url> npx tsx scripts/forensics-access-review.ts [daysBack=45]
 *
 * With REQUIRE_READ_ONLY=1 it refuses to start unless the database session is
 * read-only, so it cannot change anything even by mistake. Use a read-only
 * role/URL for that; without one, the script still only ever reads.
 *
 * Sections: 1 privileged accounts, 2 paid access with no payment on record,
 * 3 signup bursts, 4 admin tasks, 5 house banners, 6 manual payments approved,
 * 7 audit log (empty until the AuditLog table exists and has been used).
 */
import { PrismaClient } from "@prisma/client";

const db = new PrismaClient();
const DAY = 86_400_000;
const iso = (d: Date | null | undefined) => (d ? d.toISOString().replace("T", " ").slice(0, 19) + "Z" : "—");
const head = (n: number, t: string) => console.log(`\n${"=".repeat(78)}\n${n}. ${t}\n${"=".repeat(78)}`);
const note = (t: string) => console.log(`   ${t}`);

async function main() {
  if (process.env.REQUIRE_READ_ONLY === "1") {
    const [r] = await db.$queryRawUnsafe<{ transaction_read_only: string }[]>("SHOW transaction_read_only");
    if (r?.transaction_read_only !== "on") throw new Error("refusing: the database session is not read-only");
  }
  const days = Number(process.argv[2] ?? 45);
  const since = new Date(Date.now() - days * DAY);
  console.log(`Access review, last ${days} days (since ${iso(since)}). Read-only. Contains personal data.`);

  // 1 ── privileged accounts ────────────────────────────────────────────────
  head(1, "PRIVILEGED ACCOUNTS (role is not USER)");
  const priv = await db.user.findMany({
    where: { role: { not: "USER" } },
    orderBy: { createdAt: "asc" },
    select: {
      id: true, email: true, name: true, role: true, createdAt: true, updatedAt: true, passwordHash: true,
      accounts: { select: { provider: true } },
    },
  });
  console.table(
    priv.map((u) => ({
      role: u.role, email: u.email, name: u.name ?? "", created: iso(u.createdAt), lastChanged: iso(u.updatedAt),
      signIn: [u.passwordHash ? "password" : "", ...u.accounts.map((a) => a.provider)].filter(Boolean).join("+") || "none",
      recent: u.updatedAt >= since ? "CHANGED IN WINDOW" : "",
    })),
  );
  note("lastChanged is the row's updatedAt: it moves on ANY edit (role, name, password), so it is a hint, not proof of a role change.");
  note("A password-only SUPER_ADMIN is only ever created by prisma/seed.ts or by hand in the database; there is no screen that grants it.");
  const seedDefault = priv.filter((u) => /@betgenius\.local$/i.test(u.email));
  if (seedDefault.length) note(`WARNING: seed-default address present (${seedDefault.map((u) => u.email).join(", ")}). Check its password is not the seed default.`);

  // 2 ── paid access with no payment ────────────────────────────────────────
  head(2, "PAID ACCESS WITH NO PAYMENT ON RECORD (bypass candidates)");
  const subs = await db.subscription.findMany({
    where: { status: "ACTIVE", tier: { in: ["VIP", "PREMIUM"] } },
    select: {
      userId: true, tier: true, currentPeriodStart: true, currentPeriodEnd: true, paystackRef: true, lastPaymentRef: true,
      approvedById: true, approvedAt: true, createdAt: true, updatedAt: true,
      user: { select: { email: true, role: true, createdAt: true } },
    },
  });
  const ids = subs.map((s) => s.userId);
  const [paid, manual] = await Promise.all([
    db.paymentAttempt.findMany({ where: { userId: { in: ids }, status: "success" }, select: { userId: true } }),
    db.manualPayment.findMany({ where: { userId: { in: ids }, status: "APPROVED" }, select: { userId: true } }),
  ]);
  const hasPay = new Set([...paid.map((p) => p.userId), ...manual.map((p) => p.userId)]);
  const noPay = subs.filter((s) => !hasPay.has(s.userId) && !["ADMIN", "SUPER_ADMIN"].includes(s.user.role));
  console.log(`   ${subs.length} active paid subscriptions; ${noPay.length} with no successful payment and no approved manual payment (admins excluded).`);
  console.table(
    noPay
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
      .map((s) => ({
        email: s.user.email, tier: s.tier, accountCreated: iso(s.user.createdAt), subChanged: iso(s.updatedAt),
        periodEnd: iso(s.currentPeriodEnd), paystackRef: s.paystackRef ?? "", lastPaymentRef: s.lastPaymentRef ?? "",
        approvedBy: s.approvedById ?? "", approvedAt: iso(s.approvedAt),
      })),
  );
  note("Cross-check any row here against the Paystack/Korapay/Flutterwave dashboards and your bank before revoking. Legacy or comped subscriptions will also appear.");

  // 3 ── signup bursts ──────────────────────────────────────────────────────
  head(3, "SIGNUP BURSTS");
  const users = await db.user.findMany({
    where: { createdAt: { gte: since }, role: "USER" },
    orderBy: { createdAt: "asc" },
    select: { id: true, email: true, name: true, createdAt: true, passwordHash: true, accounts: { select: { provider: true } } },
  });
  const perDay = new Map<string, number>();
  const perDomain = new Map<string, number>();
  for (const u of users) {
    const d = u.createdAt.toISOString().slice(0, 10);
    perDay.set(d, (perDay.get(d) ?? 0) + 1);
    const dom = u.email.split("@")[1] ?? "?";
    perDomain.set(dom, (perDomain.get(dom) ?? 0) + 1);
  }
  console.log(`   ${users.length} ordinary signups in window.`);
  console.table([...perDay].map(([day, count]) => ({ day, count })));
  console.log("   Email domains used by 3 or more signups:");
  console.table([...perDomain].filter(([, c]) => c >= 3).sort((a, b) => b[1] - a[1]).map(([domain, count]) => ({ domain, count })));
  // 5+ signups inside any 10-minute span.
  const WIN = 10 * 60_000;
  const bursts: { from: Date; to: Date; members: typeof users }[] = [];
  for (let i = 0; i < users.length; ) {
    let j = i;
    while (j + 1 < users.length && users[j + 1].createdAt.getTime() - users[i].createdAt.getTime() <= WIN) j++;
    if (j - i + 1 >= 5) {
      bursts.push({ from: users[i].createdAt, to: users[j].createdAt, members: users.slice(i, j + 1) });
      i = j + 1;
    } else i++;
  }
  console.log(`   Bursts of 5+ signups within 10 minutes: ${bursts.length}`);
  for (const b of bursts) {
    console.log(`   — ${iso(b.from)} → ${iso(b.to)} (${b.members.length})`);
    for (const m of b.members) console.log(`       ${m.email}  ${m.name ?? ""}  [${[m.passwordHash ? "password" : "", ...m.accounts.map((a) => a.provider)].filter(Boolean).join("+")}]`);
  }

  // 4 ── admin tasks ────────────────────────────────────────────────────────
  head(4, "ADMIN TASKS (all)");
  const tasks = await db.adminTask.findMany({
    orderBy: { createdAt: "asc" },
    include: { createdBy: { select: { email: true, role: true } }, assignedTo: { select: { email: true, role: true } } },
  });
  console.table(
    tasks.map((t) => ({
      created: iso(t.createdAt), by: `${t.createdBy.email} (${t.createdBy.role})`, title: t.title.slice(0, 40),
      note: (t.description ?? "").slice(0, 30), assignedTo: t.assignedTo ? `${t.assignedTo.email} (${t.assignedTo.role})` : "", status: t.status,
    })),
  );

  // 5 ── banners ────────────────────────────────────────────────────────────
  head(5, "HOUSE BANNERS (all; images not read)");
  const banners = await db.houseBanner.findMany({
    orderBy: { createdAt: "asc" },
    select: { id: true, title: true, linkUrl: true, sponsored: true, active: true, startsAt: true, endsAt: true, views: true, clicks: true, createdAt: true, updatedAt: true },
  });
  console.table(banners.map((b) => ({ ...b, createdAt: iso(b.createdAt), updatedAt: iso(b.updatedAt), startsAt: iso(b.startsAt), endsAt: iso(b.endsAt) })));
  note("Look at linkUrl first: a banner that sends visitors to a domain you do not recognise is the one to switch off.");

  // 6 ── manual payments approved ───────────────────────────────────────────
  head(6, "MANUAL PAYMENTS APPROVED IN WINDOW (who approved each)");
  const mp = await db.manualPayment.findMany({
    where: { status: "APPROVED", reviewedAt: { gte: since } },
    orderBy: { reviewedAt: "asc" },
    include: { user: { select: { email: true } } },
  });
  const reviewers = await db.user.findMany({ where: { id: { in: [...new Set(mp.map((m) => m.reviewedById).filter(Boolean) as string[])] } }, select: { id: true, email: true, role: true } });
  const who = new Map(reviewers.map((r) => [r.id, `${r.email} (${r.role})`]));
  console.table(mp.map((m) => ({ reviewed: iso(m.reviewedAt), customer: m.user.email, tier: m.tier, method: m.method, naira: m.amountNgn, approvedBy: who.get(m.reviewedById ?? "") ?? m.reviewedById ?? "" })));

  // 7 ── audit log ──────────────────────────────────────────────────────────
  head(7, "AUDIT LOG");
  try {
    const rows = await db.auditLog.findMany({ where: { at: { gte: since } }, orderBy: { at: "asc" }, take: 2000 });
    console.log(`   ${rows.length} rows (max 2000).`);
    console.table(rows.map((r) => ({ at: iso(r.at), action: r.action, actor: r.actorEmail ?? "", target: `${r.targetType ?? ""} ${r.targetId ?? ""}`.trim(), ip: r.ip ?? "", detail: r.detail ? JSON.stringify(r.detail).slice(0, 70) : "" })));
  } catch {
    note("The AuditLog table does not exist yet (run the db-push workflow), or it could not be read. Nothing was recorded before it existed.");
  }
}

main().then(() => db.$disconnect()).catch(async (e) => { console.error(e); await db.$disconnect(); process.exit(1); });
