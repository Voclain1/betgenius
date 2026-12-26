import { prisma } from "@/lib/prisma";
import { JOB_GENERATE_VIP_PREMIUM } from "@/lib/jobRuns";
import { summarisePaidFunnel, type PaidFunnel } from "@/lib/paidFunnel";

/** Read-only: the paid funnel from the dedicated pass's own JobRun records. */
export async function loadPaidFunnel(now: Date = new Date()): Promise<PaidFunnel> {
  const since = new Date(now.getTime() - 48 * 3_600_000);
  const runs = await prisma.jobRun.findMany({
    where: { job: JOB_GENERATE_VIP_PREMIUM, ranAt: { gte: since } },
    orderBy: { ranAt: "desc" },
    take: 200,
    select: { ranAt: true, detail: true },
  });
  return summarisePaidFunnel(runs, now);
}
