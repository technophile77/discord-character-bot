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

it("tags passages with story and poem titles in a collection", () => {
  const text = [
    "I. A SCANDAL IN BOHEMIA",
    "To Sherlock Holmes she is always the woman.",
    "THE RAVEN.",
    "      Once upon a midnight dreary, while I pondered, weak and weary,",
    "IV.\nHer Habits—A Saunter",
    "I told you that I was charmed with her.",
    "      “HANS PFAALL.”",
    "Signed by the aeronaut.",
  ].join("\n\n");
  const ps = chunk("works.txt", text, 10);
  expect(ps.map((p) => p.heading)).toEqual([
    "I. A SCANDAL IN BOHEMIA",
    "THE RAVEN",
    "IV. Her Habits—A Saunter",
    "IV. Her Habits—A Saunter",
    "IV. Her Habits—A Saunter",
  ]);
});

it("ignores a capitals line that repeats on every page", () => {
  const page = "THE MOON IS A HARSH MISTRESS\n\nSome text on this page.";
  const ps = chunk("moon.txt", "Book One\n\n" + [page, page, page].join("\n\n"));
  expect(ps.every((p) => p.heading === "Book One")).toBe(true);
});

it("joins a chapter number to the title under it, and ignores capitals lines inside chapters", () => {
  const text = "CHAPTER VI\n\nMINA MURRAY’S JOURNAL\n\nLucy met me at the station.\n\nRACHE\n\nThe word was written in blood.";
  const ps = chunk("dracula.txt", text, 10);
  expect(new Set(ps.map((p) => p.heading))).toEqual(new Set(["CHAPTER VI. MINA MURRAY’S JOURNAL"]));
});

it("does not take a year under a poem for a page number", () => {
  const ps = chunk("poems.txt", "THE RAVEN.\n\nOnce upon a midnight dreary.\n\n1845\n\nULALUME\n\nThe skies they were ashen.");
  expect(ps.map((p) => p.heading)).toEqual(["THE RAVEN", "ULALUME"]);
});
