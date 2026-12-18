import { describe, expect, it } from "vitest";
import { isSpacer, spacing, verticalSpace } from "./raw";

describe("espaciado y formato sueltos", () => {
  it("se ven por su efecto", () => {
    expect(spacing("\\hfill")).toBe("fill");
    expect(spacing("\\hspace{1cm}")).toBe("space");
    expect(spacing("\\quad")).toBe("space");
    expect(spacing("\\\\[4pt]")).toBe("break");
    expect(spacing("\\\\")).toBe("break");
    expect(spacing("\\small\\bfseries ")).toBe("switch");
    expect(spacing("\\normalsize")).toBe("switch");
    expect(spacing("\\vspace{2pt}")).toBe("switch");
  });
  it("en una columna solo dejan su hueco", () => {
    for (const latex of ["\\par", "\\vspace{0pt}", "\\hfill", "\\noindent\\hspace{1cm}", "\\centering\\small"]) {
      expect(isSpacer(latex)).toBe(true);
    }
    expect(isSpacer("\\rule{1cm}{1pt}")).toBe(false);
    expect(isSpacer("\\includegraphics{a.png}")).toBe(false);
    expect(verticalSpace("\\vspace{0pt}")).toBe(0);
    expect(verticalSpace("\\vspace{1cm}\\medskip")).toBeCloseTo(34.45);
    expect(verticalSpace("\\vspace{-1cm}")).toBe(0);
  });
  it("lo demás sigue siendo código", () => {
    expect(spacing("\\seccion{Perfil}")).toBeNull();
    expect(spacing("\\hspace{1cm} texto")).toBeNull();
  });
});
