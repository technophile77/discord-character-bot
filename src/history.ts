
/** A Discord message reduced to what the conversation needs. */
export interface ChatLine {
  id: string; // Discord message id (snowflake), increasing over time
  authorName: string;
  content: string;
  fromCharacter: boolean; // posted by this channel's character webhook
}

/** Out-of-character messages are ignored, Tupperbox-style: ((like this)) or // like this. */
export function isOutOfCharacter(content: string): boolean {
  const t = content.trim();
  return t.startsWith("((") || t.startsWith("//") || t.startsWith("[[");
}

/** Format a person's line the way the character sees it. */
export function formatLine(line: ChatLine): string {
  return `${line.authorName}: ${line.content.trim()}`;
}

/**
 * The people's lines the character has not seen yet: everything after
 * `lastMessageId` (or the newest `fallback` lines when there is no marker),
 * skipping out-of-character lines and the character's own posts.
 */
export function unseenLines(lines: ChatLine[], lastMessageId: string | null, fallback: number): ChatLine[] {
  const idx = lastMessageId ? lines.findIndex((l) => l.id === lastMessageId) : -1;
  const after = idx >= 0 ? lines.slice(idx + 1) : lastMessageId ? lines.filter((l) => isNewer(l.id, lastMessageId)) : lines.slice(-fallback);
  return after.filter((l) => !l.fromCharacter && l.content.trim() && !isOutOfCharacter(l.content));
}

/** The conversation as it stands, for a brand-new session: people and the character. */
export function recentTranscript(lines: ChatLine[], take: number): string[] {
  return lines
    .filter((l) => l.content.trim() && !isOutOfCharacter(l.content))
    .slice(-take)
    .map((l) => (l.fromCharacter ? `${l.authorName} (you): ${l.content.trim()}` : formatLine(l)));
}

/** Compare Discord snowflakes (numeric strings) without losing precision. */
export function isNewer(id: string, than: string): boolean {
  if (!/^\d+$/.test(id) || !/^\d+$/.test(than)) return id > than;
  return BigInt(id) > BigInt(than);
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
