import Anthropic from "@anthropic-ai/sdk";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface ReplyRequest {
  system: Anthropic.TextBlockParam[];
  messages: Anthropic.MessageParam[];
}

export type ReplyResult =
  | { ok: true; text: string }
  | { ok: false; reason: "refusal" | "empty" | "max_tokens"; detail?: string };

export class CharacterModel {
  private client: Anthropic;

  constructor(
    private model: string,
    private effort: Effort,
    client?: Anthropic,
  ) {
    // Credentials come from ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN or an `ant auth login` profile.
    this.client = client ?? new Anthropic();
  }

  async reply(req: ReplyRequest): Promise<ReplyResult> {
    const response = await this.client.beta.messages.create({
      model: this.model,
      max_tokens: 4000,
      thinking: { type: "adaptive" },
      output_config: { effort: this.effort },
      // If the model declines, let the API retry on a suitable fallback model.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: req.system,
      messages: req.messages,
    });

    if (response.stop_reason === "refusal") {
      return { ok: false, reason: "refusal", detail: response.stop_details?.category ?? undefined };
    }
    const text = response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("")
      .trim();
    if (response.stop_reason === "max_tokens") return { ok: false, reason: "max_tokens" };
    if (!text) return { ok: false, reason: "empty" };
    return { ok: true, text };
  }
}
