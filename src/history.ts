import type Anthropic from "@anthropic-ai/sdk";

/** A Discord message reduced to what the conversation needs. */
export interface ChatLine {
  authorName: string;
  content: string;
  fromCharacter: boolean; // posted by this channel's character webhook
}

/** Out-of-character messages are ignored, Tupperbox-style: ((like this)) or // like this. */
export function isOutOfCharacter(content: string): boolean {
  const t = content.trim();
  return t.startsWith("((") || t.startsWith("//") || t.startsWith("[[");
}

/**
 * Turn recent channel lines (oldest first) into Messages API turns.
 * People's messages become user turns prefixed with their name; the character's
 * own webhook posts become assistant turns. The list starts and ends with a user turn.
 */
export function toMessages(lines: ChatLine[]): Anthropic.MessageParam[] {
  const merged: { role: "user" | "assistant"; parts: string[] }[] = [];
  for (const line of lines) {
    const content = line.content.trim();
    if (!content || isOutOfCharacter(content)) continue;
    const role = line.fromCharacter ? "assistant" : "user";
    const text = line.fromCharacter ? content : `${line.authorName}: ${content}`;
    const last = merged[merged.length - 1];
    if (last && last.role === role) last.parts.push(text);
    else merged.push({ role, parts: [text] });
  }
  while (merged.length && merged[0].role !== "user") merged.shift();
  while (merged.length && merged[merged.length - 1].role !== "user") merged.pop();
  return merged.map((m) => ({ role: m.role, content: m.parts.join("\n") }));
}

/** Text used to pick source passages: the newest few user lines weigh most. */
export function retrievalQuery(lines: ChatLine[], take = 3): string {
  return lines
    .filter((l) => !l.fromCharacter && !isOutOfCharacter(l.content))
    .slice(-take)
    .map((l) => l.content)
    .join("\n");
}

/** Discord caps messages at 2000 characters; split on paragraph/sentence boundaries. */
export function splitForDiscord(text: string, limit = 2000): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > limit) {
    let cut = rest.lastIndexOf("\n\n", limit);
    if (cut < limit / 2) cut = rest.lastIndexOf(". ", limit) + 1;
    if (cut < limit / 2) cut = rest.lastIndexOf(" ", limit);
    if (cut <= 0) cut = limit;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}
