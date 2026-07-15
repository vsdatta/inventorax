import { describe, expect, it, vi, afterEach } from "vitest";

// Regression coverage for the expanded code-symbol taxonomy (queue, event,
// workflow_state_machine, policy_engine, ai_agent, tool_call, deployment):
// the AI extraction path must correctly surface these specific categories
// when they're genuinely present, and — matching the rest of Phase 4's
// no-fabrication contract — the degrade path (no AI key) must return an
// empty array rather than guessing a default/generic type.

vi.mock("@workspace/integrations-openai-ai-server", () => ({
  openai: {
    chat: {
      completions: {
        create: vi.fn(),
      },
    },
  },
}));

const { openai } = await import("@workspace/integrations-openai-ai-server");
const createSpy = vi.mocked(openai.chat.completions.create);
const { extractCodeSymbols } = await import("../src/lib/projectAudit");

afterEach(() => {
  vi.clearAllMocks();
  delete process.env.AI_INTEGRATIONS_OPENAI_API_KEY;
});

describe("extractCodeSymbols taxonomy", () => {
  it("classifies a queue consumer excerpt with the new 'queue' symbol type", async () => {
    process.env.AI_INTEGRATIONS_OPENAI_API_KEY = "test-key";
    createSpy.mockResolvedValue({
      choices: [
        {
          message: {
            content: JSON.stringify({
              symbols: [
                {
                  file: "src/workers/emailQueueConsumer.ts",
                  symbolType: "queue",
                  name: "emailQueueConsumer",
                  description: "Consumes jobs from the 'send-email' BullMQ queue",
                  excerpt: "new Worker('send-email', async (job) => { ... })",
                },
              ],
            }),
          },
        },
      ],
    } as never);

    const symbols = await extractCodeSymbols({
      projectName: "Fixture project",
      textSamples: [
        {
          file: "src/workers/emailQueueConsumer.ts",
          text: "new Worker('send-email', async (job) => { await sendEmail(job.data); })",
        },
      ],
    });

    expect(symbols).toHaveLength(1);
    expect(symbols[0].symbolType).toBe("queue");
    expect(symbols[0].file).toBe("src/workers/emailQueueConsumer.ts");
    expect(createSpy).toHaveBeenCalledTimes(1);
  });

  it("returns an empty array when no AI key is present, never a guessed/default symbol", async () => {
    delete process.env.AI_INTEGRATIONS_OPENAI_API_KEY;

    const symbols = await extractCodeSymbols({
      projectName: "Fixture project",
      textSamples: [
        {
          file: "src/workers/emailQueueConsumer.ts",
          text: "new Worker('send-email', async (job) => { await sendEmail(job.data); })",
        },
      ],
    });

    expect(symbols).toEqual([]);
    expect(createSpy).not.toHaveBeenCalled();
  });

  it("returns an empty array when there are no text samples, even with an AI key present", async () => {
    process.env.AI_INTEGRATIONS_OPENAI_API_KEY = "test-key";

    const symbols = await extractCodeSymbols({
      projectName: "Fixture project",
      textSamples: [],
    });

    expect(symbols).toEqual([]);
    expect(createSpy).not.toHaveBeenCalled();
  });
});
