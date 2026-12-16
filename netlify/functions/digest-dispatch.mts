// The daily digest job, as a Netlify background function: Netlify answers
// 202 at once and lets this run for up to 15 minutes (ordinary functions
// stop at 60s, too short to gather from X and write an essay).
//
// Called by pg_cron through pg_net every 5 minutes, only when the database
// says there's work (see the digest_pipeline migration), at
// https://<site>/.netlify/functions/digest-dispatch
import { hasCronSecret } from "../../lib/digest/cron-auth";
import { runTick } from "../../lib/digest/run";
import { serverEnv } from "../../lib/env";

export default async function digestDispatch(request: Request) {
  if (!hasCronSecret(request.headers.get("authorization"), serverEnv().CRON_SECRET)) {
    console.warn("Dispatch refused: wrong or missing secret.");
    return;
  }
  // Never throw: Netlify retries a failed background run, and the next
  // cron tick (or the stale-job rule) already covers retries.
  try {
    // Always live X data: this only runs deployed, and NODE_ENV isn't
    // guaranteed inside Netlify functions (it decides sample vs live elsewhere).
    const { dispatch, processed } = await runTick({ live: true });
    console.log(
      `Dispatch: ${dispatch.created} queued, ${dispatch.advanced} rescheduled. Processed: ${
        processed.map((p) => `${p.status} in ${Math.round(p.durationMs / 1000)}s`).join(", ") || "none"
      }`,
    );
  } catch (err) {
    console.error("Dispatch tick failed:", err instanceof Error ? err.message : err);
  }
}

export const config = { background: true };
