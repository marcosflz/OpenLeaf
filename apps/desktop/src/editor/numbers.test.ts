import { expect, test } from "vitest";
import { DEFAULT, formatNumber, numbersValue, pageLabel, parseNumbers, presets, textProblem } from "./numbers";

test("el valor va y vuelve", () => {
  const value = "top-right|roman|3|skip|Página # de ##";
  expect(numbersValue(parseNumbers(value)!)).toBe(value);
  expect(numbersValue(DEFAULT)).toBe("bottom-center|arabic|1|all|#");
  for (const none of ["none", "other", "", null]) expect(parseNumbers(none)).toBeNull();
});

test("el número se ve como lo escribe LaTeX", () => {
  expect([4, 9, 1994].map((n) => formatNumber(n, "roman"))).toEqual(["iv", "ix", "mcmxciv"]);
  expect(formatNumber(3, "Alph")).toBe("C");
  const number = { ...DEFAULT, start: 5, skip: true, text: "Página # de ##" };
  expect(pageLabel(number, 0, 9)).toBe("");
  expect(pageLabel(number, 1, 9)).toBe("Página 6 de 9");
});

test("solo se aceptan textos que se saben escribir", () => {
  for (const text of [...presets("es"), ...presets("eu"), "50 % · #", "*"]) expect(textProblem(text)).toBeUndefined();
  expect(textProblem("Página")).toMatch(/Falta #/);
  expect(textProblem("solo ##")).toMatch(/Falta #/);
  expect(textProblem("\\input #")).toMatch(/No se puede usar/);
});
