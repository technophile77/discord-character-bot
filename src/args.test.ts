import { splitArgs } from "./args";

it("does not read an option's value as a file", () => {
  expect(splitArgs(["mannie.txt", "--anachronism", "How did the rocks go?", "moon.txt"])).toEqual({
    files: ["mannie.txt", "moon.txt"],
    flags: { "--anachronism": "How did the rocks go?" },
  });
  expect(splitArgs(["--anachronism", "Guns?", "a.txt"]).files).toEqual(["a.txt"]);
});
