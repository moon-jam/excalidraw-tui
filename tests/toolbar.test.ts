import { describe, expect, it } from "vitest";
import { InputParser } from "../src/input.ts";
import { routeEvent, toolAt, toolbarLine } from "../src/toolbar.ts";

const cell = { width: 10, height: 20 };
const parse = (bytes: string) => new InputParser().feed(bytes);

describe("toolbar", () => {
  it("lists the tools with their letters and shows the active one in reverse video", () => {
    const line = toolbarLine("rectangle", 200);
    expect(line).toContain(" V select \x1b[7m R rectangle \x1b[0m D diamond ");
    expect(line).toContain(" H hand ");
  });

  it("fits the terminal's width", () => {
    expect(toolbarLine("selection", 30)).toBe(
      `\x1b[1;1H\x1b[7m V select \x1b[0m R rectangle ${" ".repeat(7)}`,
    );
  });

  it("finds the tool under a column", () => {
    expect([1, 10, 11, 23, 24].map(toolAt)).toEqual([
      "selection",
      "selection",
      "rectangle",
      "rectangle",
      "diamond",
    ]);
    expect(toolAt(500)).toBeUndefined();
  });

  it("picks a tool for a press on the first row and moves other positions up a row", () => {
    const [press, drag] = parse("\x1b[<0;151;11M\x1b[<32;151;61M");
    expect(press && routeEvent(press, cell)).toEqual({ tool: "rectangle" });
    expect(drag && routeEvent(drag, cell)).toMatchObject({ event: { x: 150, y: 40 } });
  });
});
