import { createHash, timingSafeEqual } from "node:crypto";
import { after } from "next/server";
import { runTick } from "@/lib/digest/run";
import { serverEnv } from "@/lib/env";

// Vercel Hobby's limit (Fluid compute): the work after the response runs
// inside this too. lib/config.ts digest.claimBudgetMs keeps it well inside.
export const maxDuration = 300;

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Constant-time comparison of the bearer token with CRON_SECRET. */
function authorized(request: Request): boolean {
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  return token.length > 0 && timingSafeEqual(digest(token), digest(serverEnv().CRON_SECRET));
}

// Called by pg_cron through pg_net every 5 minutes (see the migration
// digest_pipeline). Answers at once; the work happens after the response.
export async function POST(request: Request) {
  if (!authorized(request)) {
    return Response.json({ error: "Not allowed." }, { status: 401 });
  }
  after(async () => {
    try {
      const { dispatch, processed } = await runTick();
      console.log(
        `Dispatch: ${dispatch.created} queued, ${dispatch.advanced} rescheduled. Processed: ${
          processed.map((p) => `${p.status} in ${Math.round(p.durationMs / 1000)}s`).join(", ") || "none"
        }`,
      );
    } catch (err) {
      console.error("Dispatch tick failed:", err instanceof Error ? err.message : err);
    }
  });
  return Response.json({ accepted: true }, { status: 202 });
}
