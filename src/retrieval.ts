/**
 * Lightweight passage retrieval over a character's source texts.
 * Whole books are too large to send with every message, so the text is split into
 * passages tagged with their chapter/book heading, and the best matches for the
 * recent conversation are scored with BM25.
 */

export interface Passage {
  file: string;
  heading: string; // e.g. "BOOK IX" or "" when none seen yet
  text: string;
}

const HEADING =
  /^\s*((?:BOOK|Book|CHAPTER|Chapter|CANTO|Canto|PART|Part|LETTER|Letter|SCROLL|Scroll)\s+(?:[IVXLCDM]+|\d+|[A-Z][a-z]+)\b.*)$/;

const STOPWORDS = new Set(
  (
    "a an and are as at be but by for from had has have he her him his i if in into is it its " +
    "me my no not of on or our she so than that the their them then there they this to was we " +
    "were what when which who will with you your yours shall should would could do does did " +
    "all any been being can may might must nor o oh up out upon unto thee thou thy thine ye"
  ).split(" "),
);

export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[a-z][a-z']+/g) ?? [])
    .map((t) => t.replace(/'s$/, "").replace(/'/g, ""))
    .filter((t) => t.length > 2 && !STOPWORDS.has(t));
}

const PAGE_NUMBER = /^\s*\d{1,4}\s*$/;
/** A heading alone on its own line, e.g. "Book One" or "CHAPTER IX." */
const HEADING_LINE =
  /^\s*((?:BOOK|Book|CHAPTER|Chapter|CANTO|Canto|PART|Part|LETTER|Letter)\s+(?:[IVXLCDM]+|\d+|[A-Z][a-z]+|[A-Z]+)\.?)\s*$/;

/**
 * A story or poem title in a collection, which has no BOOK or CHAPTER keyword:
 * a short paragraph at the start of the line, either in capitals ("THE RAVEN.",
 * "MS. FOUND IN A BOTTLE") or a Roman numeral and a title ("I. A SCANDAL IN
 * BOHEMIA", "IV. Her Habits—A Saunter").
 */
function isTitle(raw: string, para: string): boolean {
  if (para.length > 80 || /^\s/.test(raw)) return false;
  if (/^[IVXLC]+\.\s+[A-Z]/.test(para)) return true;
  return /^[A-Z]/.test(para) && !/[a-z]/.test(para) && (para.match(/[A-Z]/g) ?? []).length >= 4;
}

/**
 * Split a source text into ~maxChars passages on paragraph boundaries, tracking
 * headings ("Book One", "CHAPTER IX") and, for text extracted from a PDF, page
 * numbers that sit alone on a line.
 */
export function chunk(file: string, text: string, maxChars = 1400): Passage[] {
  const passages: Passage[] = [];
  let heading = "";
  let page: number | null = null;
  let startPage: number | null = null;
  let buf: string[] = [];
  let len = 0;
  const label = () => {
    const p = startPage !== null ? `p. ${startPage}` : "";
    return [heading, p].filter(Boolean).join(", ");
  };
  const flush = () => {
    const body = buf.join("\n\n").trim();
    if (body) passages.push({ file, heading: label(), text: body });
    buf = [];
    len = 0;
    startPage = page !== null ? page + 1 : null;
  };
  const push = (part: string) => {
    if (len === 0) startPage = page !== null ? page + 1 : startPage;
    buf.push(part);
    len += part.length + 2;
  };

  // Treat lone page numbers as paragraph breaks and remember them.
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const paragraphs: (string | { page: number })[] = [];
  let cur: string[] = [];
  const endPara = () => {
    if (cur.length) paragraphs.push(cur.join("\n"));
    cur = [];
  };
  for (const line of lines) {
    // A year alone on a line, under a poem, is not a page number.
    if (PAGE_NUMBER.test(line) && parseInt(line, 10) < 1000) {
      endPara();
      paragraphs.push({ page: parseInt(line, 10) });
    } else if (HEADING_LINE.test(line)) {
      endPara();
      paragraphs.push(line.trim());
      endPara();
    } else if (!line.trim()) {
      endPara();
    } else {
      cur.push(line);
    }
  }
  endPara();

  // A capitals line that keeps coming back is a running page header, not a title.
  const seen = new Map<string, number>();
  let chapterOnly = false;
  let hasChapters = false;
  for (const item of paragraphs) if (typeof item === "string") seen.set(item.trim(), (seen.get(item.trim()) ?? 0) + 1);

  for (const item of paragraphs) {
    if (typeof item !== "string") {
      page = item.page;
      continue;
    }
    const para = item.replace(/-\s*\n\s*(?=[a-z])/g, "").replace(/\s*\n\s*/g, " ").trim();
    if (!para) continue;
    const h = para.length < 120 ? para.match(HEADING) : null;
    if (h) {
      flush();
      heading = h[1].trim();
      chapterOnly = true;
      hasChapters = true;
      continue;
    }
    // Once a text has chapters, a capitals line elsewhere is a signature or a word on a
    // wall ("RACHE"), not a title.
    if ((seen.get(item.trim()) ?? 0) <= 2 && (chapterOnly || !hasChapters) && isTitle(item, para)) {
      flush();
      const title = para.replace(/\.$/, "");
      // "CHAPTER VI" then "MINA MURRAY'S JOURNAL" is one heading.
      heading = chapterOnly ? `${heading.replace(/\.$/, "")}. ${title}` : title;
      chapterOnly = false;
      continue;
    }
    chapterOnly = false;
    if (para.length > maxChars) {
      // Long paragraph (or a whole PDF page): split on sentence ends.
      const sentences = para.match(/[^.!?]+[.!?]+["'\u201D\u2019)\]]*\s*|[^.!?]+$/g) ?? [para];
      for (const s of sentences) {
        if (len + s.length > maxChars && len > 0) flush();
        push(s.trim());
      }
      continue;
    }
    if (len + para.length > maxChars && len > 0) flush();
    push(para);
  }
  flush();
  return passages;
}

export class SourceIndex {
  private docs: { passage: Passage; tf: Map<string, number>; len: number }[] = [];
  private df = new Map<string, number>();
  private avgLen = 0;

  constructor(sources: { file: string; text: string }[]) {
    for (const { file, text } of sources) {
      for (const passage of chunk(file, text)) {
        const tokens = tokenize(passage.text);
        const tf = new Map<string, number>();
        for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
        for (const t of tf.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
        this.docs.push({ passage, tf, len: tokens.length });
      }
    }
    this.avgLen = this.docs.reduce((s, d) => s + d.len, 0) / Math.max(1, this.docs.length);
  }

  get size() {
    return this.docs.length;
  }

  search(query: string, k = 5, maxChars = 7000): Passage[] {
    const terms = [...new Set(tokenize(query))];
    if (!terms.length || !this.docs.length) return [];
    const N = this.docs.length;
    const k1 = 1.2;
    const b = 0.75;
    const scored = this.docs
      .map((d) => {
        let score = 0;
        for (const t of terms) {
          const f = d.tf.get(t);
          if (!f) continue;
          const n = this.df.get(t) ?? 0;
          const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
          score += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.len) / this.avgLen));
        }
        return { d, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b2) => b2.score - a.score);
    const out: Passage[] = [];
    let total = 0;
    for (const { d } of scored) {
      if (out.length >= k) break;
      if (total + d.passage.text.length > maxChars && out.length > 0) break;
      out.push(d.passage);
      total += d.passage.text.length;
    }
    return out;
  }
}

/** Normalise text for "does this quotation really appear in the source" checks. */
export function normaliseForMatch(text: string): string {
  return text
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function appearsIn(quote: string, sources: { text: string }[]): boolean {
  const q = normaliseForMatch(quote);
  return sources.some((s) => normaliseForMatch(s.text).includes(q));
}
