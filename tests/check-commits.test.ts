import { describe, expect, it } from "vitest";
import { cleanMessage, problems } from "../scripts/check-commits.ts";

describe("commit messages", () => {
  it("accepts a well-formed message", () => {
    expect(problems("Draw the overview diagram\n\nExplain why.\n", 100)).toEqual([]);
  });

  it("accepts a type prefix before the capital letter", () => {
    expect(problems("fix(cli): Restore the terminal on errors\n")).toEqual([]);
  });

  it.each([
    ["Fix 中文", /English/],
    [`${"A".repeat(51)}`, /51 characters/],
    ["fix the bug", /capital/],
    ["Fix the bug.", /period/],
    ["Fix the bug\nno blank line", /blank line/],
    [`Fix the bug\n\n${"word ".repeat(15)}`, /wrap the body at 72/],
  ])("rejects %j", (message, rule) => {
    expect(problems(message).join("\n")).toMatch(rule);
  });

  it("allows long lines without spaces, such as URLs", () => {
    expect(problems(`Fix the bug\n\nhttps://example.com/${"a".repeat(80)}\n`)).toEqual([]);
  });

  it("needs a body once a commit changes more than 20 lines", () => {
    expect(problems("Fix the bug\n", 20)).toEqual([]);
    expect(problems("Fix the bug\n", 21).join()).toMatch(/explain what and why/);
  });

  it("does not count trailers as a body", () => {
    expect(problems("Fix the bug\n\nCo-authored-by: A <a@example.com>\n", 30).join()).toMatch(
      /explain what and why/,
    );
  });
});

describe("the commit-msg hook's message", () => {
  it("drops the comment lines and everything below the scissors line, as git does", () => {
    const file =
      "Draw the overview diagram\n\nExplain why.\n# Please enter the commit message\n# ------------------------ >8 ------------------------\ndiff --git a/x b/x\n";
    expect(cleanMessage(file)).toBe("Draw the overview diagram\n\nExplain why.\n");
    expect(problems(cleanMessage(`${"A".repeat(53)}\n# comment\n`))).toEqual([
      "the subject has 53 characters, keep it within 50",
    ]);
  });
});
