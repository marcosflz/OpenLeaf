import { describe, expect, it } from "vitest";
import { spacing } from "./raw";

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
  it("lo demás sigue siendo código", () => {
    expect(spacing("\\smallskip")).toBeNull();
    expect(spacing("\\seccion{Perfil}")).toBeNull();
    expect(spacing("\\hspace{1cm} texto")).toBeNull();
  });
});
