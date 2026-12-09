import { splitReply, parseLedger, moodOf } from "./ledger";

describe("splitReply", () => {
  it("separates the in-character text from the ledger", () => {
    const r = splitReply(
      "You are steeped in insolence.\n\nMOOD: 4\nKNOWS: Dana says she is from Ithaca\nOWES: nothing\nGRUDGES: Dana called me a coward",
    );
    expect(r.body).toBe("You are steeped in insolence.");
    expect(parseLedger(r.ledger!)).toEqual({
      MOOD: "4",
      KNOWS: "Dana says she is from Ithaca",
      OWES: "nothing",
      GRUDGES: "Dana called me a coward",
    });
    expect(moodOf(r.ledger!)).toBe(4);
  });

  it("handles fenced and bold ledgers and multi-line fields", () => {
    const r = splitReply("Go.\n\n```\n**MOOD:** 5\nKNOWS: a\nOWES: b\nGRUDGES: one\ntwo\n```");
    expect(r.body).toBe("Go.");
    expect(parseLedger(r.ledger!).GRUDGES).toBe("one\ntwo");
  });

  it("returns no ledger when it is missing or incomplete", () => {
    expect(splitReply("Just words.").ledger).toBeNull();
    expect(splitReply("Words.\nMOOD: 3\nKNOWS: x").ledger).toBeNull();
  });
});
