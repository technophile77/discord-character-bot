import { chunk, SourceIndex, appearsIn } from "./retrieval";

const BOOK = `BOOK I

Sing, O goddess, the anger of Achilles son of Peleus.

The quarrel began over the girl Chryseis and her father the priest.

BOOK IX

Ulysses spoke to Achilles of gifts, of tripods and horses, but Achilles would not be appeased.`;

it("tags passages with the book they come from", () => {
  const ps = chunk("iliad.txt", BOOK);
  expect(ps[0].heading).toBe("BOOK I");
  expect(ps[ps.length - 1].heading).toBe("BOOK IX");
});

it("tracks PDF page numbers and joins wrapped lines", () => {
  const ps = chunk("moon.txt", "Book One\nThe start of a long\nsentence here.\n7\nMore text on the next page.\n8\n", 40);
  expect(ps[0].heading).toBe("Book One");
  expect(ps[0].text).toContain("The start of a long sentence here.");
  expect(ps.some((p) => p.heading === "Book One, p. 8")).toBe(true);
});

it("finds the passage that matches the conversation", () => {
  const idx = new SourceIndex([{ file: "iliad.txt", text: BOOK }]);
  const [top] = idx.search("Will you take the gifts and horses Ulysses offers?");
  expect(top.heading).toBe("BOOK IX");
  expect(idx.search("zzz qqq")).toEqual([]);
});

it("checks quotations against the source, ignoring whitespace and curly quotes", () => {
  const src = [{ text: "He said “go”   and\nwent." }];
  expect(appearsIn('He said "go" and went.', src)).toBe(true);
  expect(appearsIn("He said stay.", src)).toBe(false);
});
