#!/usr/bin/env node
/**
 * Rebuilds the public-domain source texts in ./sources from Project Gutenberg.
 *
 * Each book is downloaded as plain text and everything outside the
 * "*** START OF ..." / "*** END OF ..." markers is removed: the header, the
 * footer and the Project Gutenberg License. The Project Gutenberg License allows
 * this: once every reference to Project Gutenberg is gone, what remains is the
 * public-domain work itself, and it is no longer distributed under their
 * trademark. The script fails if the word "Gutenberg" is still in the result.
 *
 * Usage: node scripts/fetch-sources.mjs
 */
import { writeFile, mkdir } from "node:fs/promises";

const BOOKS = [
  // The 1916 reprint ends with a publisher's list of other books.
  { file: "dracula.txt", id: 345, endAfter: /^\s*THE END\s*$/m },
  { file: "carmilla.txt", id: 10007 },
  { file: "holmes-study-in-scarlet.txt", id: 244 },
  { file: "holmes-sign-of-the-four.txt", id: 2097 },
  { file: "holmes-adventures.txt", id: 1661 },
  // Volume 1 opens with essays by others on Poe's life and death. Poe plays himself
  // in 1849, so the text starts at his first tale.
  { file: "poe-works-1.txt", id: 2147, startAt: /^THE UNPARALLELED ADVENTURES OF ONE HANS PFAAL \(\*1\)/m },
  { file: "poe-works-2.txt", id: 2148 },
  { file: "poe-works-3.txt", id: 2149 },
  { file: "poe-works-4.txt", id: 2150 },
  { file: "poe-works-5.txt", id: 2151 },
];

export function stripGutenberg(raw, startAt, endAfter) {
  let text = raw.replace(/\r\n/g, "\n");
  const start = text.search(/^\*\*\* ?START OF (THE|THIS) PROJECT GUTENBERG EBOOK.*$/m);
  const end = text.search(/^\*\*\* ?END OF (THE|THIS) PROJECT GUTENBERG EBOOK.*$/m);
  if (start < 0 || end < 0) throw new Error("Could not find the START/END markers");
  text = text.slice(text.indexOf("\n", start) + 1, end);
  if (startAt) {
    const at = text.search(startAt);
    if (at < 0) throw new Error(`Could not find ${startAt}`);
    text = text.slice(at);
  }
  if (endAfter) {
    const m = text.match(endAfter);
    if (!m) throw new Error(`Could not find ${endAfter}`);
    text = text.slice(0, m.index + m[0].length);
  }
  text = text.trim() + "\n";
  if (/gutenberg/i.test(text)) throw new Error("A Project Gutenberg reference is left in the text");
  return text;
}

async function main() {
  const dir = new URL("../sources/", import.meta.url);
  await mkdir(dir, { recursive: true });
  for (const b of BOOKS) {
    const url = `https://www.gutenberg.org/cache/epub/${b.id}/pg${b.id}.txt`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Download failed (${res.status}) for ${url}`);
    const text = stripGutenberg(await res.text(), b.startAt, b.endAfter);
    await writeFile(new URL(b.file, dir), text, "utf8");
    console.log(`${b.file}: ${text.length} characters`);
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("fetch-sources.mjs")) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
