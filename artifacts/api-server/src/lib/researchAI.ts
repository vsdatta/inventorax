import { logger } from "./logger";

/**
 * Shared grounded-JSON helper for the research intelligence engines
 * (conflict scanning, duplicate comparison, gap detection, contribution
 * suggestion). Mirrors the pattern already used in extraction.ts: the model
 * must ground every claim in the text it's given and return strict JSON, or
 * we treat the analysis as unavailable rather than inventing a result.
 * Returns null if there's no API key configured or the call fails —
 * callers must treat null as "insufficient evidence to run this analysis"
 * and say so explicitly, never fall back to a fabricated answer.
 */
export async function groundedJsonCompletion(params: {
  system: string;
  user: string;
  maxTokens?: number;
}): Promise<Record<string, unknown> | null> {
  if (!process.env.AI_INTEGRATIONS_OPENAI_API_KEY) return null;
  try {
    const { openai } = await import(
      "@workspace/integrations-openai-ai-server"
    );
    const response = await openai.chat.completions.create({
      model: "gpt-5.4",
      max_completion_tokens: params.maxTokens ?? 3000,
      messages: [
        { role: "system", content: params.system },
        { role: "user", content: params.user },
      ],
      response_format: { type: "json_object" },
    });
    const content = response.choices[0]?.message?.content;
    if (!content) return null;
    try {
      return JSON.parse(content) as Record<string, unknown>;
    } catch {
      return null;
    }
  } catch (error) {
    logger.warn({ err: error }, "grounded analysis skipped");
    return null;
  }
}
