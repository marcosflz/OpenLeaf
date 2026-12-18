import { describe, expect, it } from "vitest";
import { diffLines, hunks } from "./diff";

describe("diferencias del asistente", () => {
  it("marca lo añadido y lo quitado en su sitio", () => {
    const lines = diffLines("a\nb\nc\nd", "a\nB\nc\nd\ne");
    expect(lines).toEqual([
      { kind: "same", text: "a" },
      { kind: "remove", text: "b" },
      { kind: "add", text: "B" },
      { kind: "same", text: "c" },
      { kind: "same", text: "d" },
      { kind: "add", text: "e" },
    ]);
  });

  it("los tramos sin cambios lejanos se pliegan", () => {
    const before = Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n");
    const after = before.replace("l3", "x3").replace("l16", "x16");
    const shown = hunks(diffLines(before, after), 1);
    expect(shown.filter((line) => line === null)).toHaveLength(1);
    expect(shown.filter((line) => line?.kind === "add").map((line) => line!.text)).toEqual(["x3", "x16"]);
  });
});
