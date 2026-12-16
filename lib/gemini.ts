import "@/lib/server-only";
import { ApiError, GoogleGenAI, ThinkingLevel } from "@google/genai";
import { z } from "zod";
import { config } from "@/lib/config";
import { serverEnv } from "@/lib/env";
import type { Meter } from "@/lib/usage";

export type ModelRole = "writer" | "light";

export class GeminiCapReached extends Error {
  constructor(role: ModelRole) {
    super(`Daily Gemini cap reached for the ${role} model.`);
    this.name = "GeminiCapReached";
  }
}

export type StructuredResult<T> = { data: T; model: string; role: ModelRole; requests: number };

const RETRYABLE = new Set([429, 500, 503]);
/** No attempt starts with less than this left before the deadline. */
const MIN_ATTEMPT_MS = 20_000;
/** No single request waits longer than this. */
const MAX_ATTEMPT_MS = 150_000;
/** Time kept back from the writer so the light model can still answer if it times out. */
const FALLBACK_RESERVE_MS = 50_000;

/** The deadline came before an answer. Not retried: there's no time left. */
export class GeminiOutOfTime extends Error {
  constructor(role: ModelRole) {
    super(`The ${role} model didn't answer in time.`);
    this.name = "GeminiOutOfTime";
  }
}

const isTimeout = (err: unknown) =>
  err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");

let client: GoogleGenAI | null = null;
function ai() {
  client ??= new GoogleGenAI({ apiKey: serverEnv().GEMINI_API_KEY });
  return client;
}

/**
 * One structured-output call. Each request is metered (1 unit) against the
 * role's daily cap. On 429/500/503 it retries once; if `fallback` is set and
 * the call still fails (or the writer's cap is reached), it tries the light
 * model once.
 */
export async function generateStructured<S extends z.ZodType>(opts: {
  role: ModelRole;
  system: string;
  prompt: string;
  schema: S;
  meters: Partial<Record<ModelRole, Meter>>;
  fallback?: boolean;
  temperature?: number;
  /** Epoch ms by which every attempt must have finished (keeps runs inside maxDuration). */
  deadline?: number;
}): Promise<StructuredResult<z.infer<S>>> {
  const jsonSchema = z.toJSONSchema(opts.schema, { target: "draft-2020-12", io: "output" });
  let requests = 0;

  const attempt = async (role: ModelRole) => {
    const meter = opts.meters[role];
    if (!meter) throw new Error(`No usage meter for the ${role} model.`);
    const left = (opts.deadline ?? Infinity) - Date.now();
    if (left < MIN_ATTEMPT_MS) throw new GeminiOutOfTime(role);
    const canStillFallBack = opts.fallback && role === "writer" && left - FALLBACK_RESERVE_MS >= MIN_ATTEMPT_MS;
    const reserve = canStillFallBack ? FALLBACK_RESERVE_MS : 0;
    if (!(await meter.reserve(1))) throw new GeminiCapReached(role);
    requests += 1;
    let reached = false;
    try {
      const response = await ai().models.generateContent({
        model: config.models[role],
        contents: opts.prompt,
        config: {
          systemInstruction: opts.system,
          responseMimeType: "application/json",
          responseJsonSchema: jsonSchema,
          temperature: opts.temperature,
          thinkingConfig: { thinkingLevel: ThinkingLevel[config.gemini.thinkingLevel[role]] },
          abortSignal: AbortSignal.timeout(Math.min(left - reserve, MAX_ATTEMPT_MS)),
        },
      });
      reached = true;
      const text = response.text;
      if (!text) throw new Error(`The ${role} model returned no text.`);
      const parsed = opts.schema.safeParse(JSON.parse(text));
      if (!parsed.success) {
        throw new Error(`The ${role} model's answer didn't match the schema: ${parsed.error.issues[0]?.message}`);
      }
      return { data: parsed.data as z.infer<S>, model: config.models[role], role };
    } catch (err) {
      // An API error or a timeout both mean the request reached Google.
      if (err instanceof ApiError || isTimeout(err)) reached = true;
      if (isTimeout(err)) throw new GeminiOutOfTime(role);
      throw err;
    } finally {
      // A request that reached Google counts toward its daily limit.
      await meter.settle(1, reached ? 1 : 0);
    }
  };

  const retryable = (err: unknown) => err instanceof ApiError && RETRYABLE.has(err.status);

  try {
    try {
      return { ...(await attempt(opts.role)), requests };
    } catch (err) {
      if (!retryable(err)) throw err;
      await new Promise((r) => setTimeout(r, 2000));
      return { ...(await attempt(opts.role)), requests };
    }
  } catch (err) {
    const canFallBack =
      opts.fallback &&
      opts.role === "writer" &&
      (retryable(err) || err instanceof GeminiCapReached || err instanceof GeminiOutOfTime);
    if (!canFallBack) throw err;
    return { ...(await attempt("light")), requests };
  }
}
