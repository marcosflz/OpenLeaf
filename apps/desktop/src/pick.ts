/** Imágenes que LaTeX sabe incluir. */
const IMAGE_FILES = ".png,.jpg,.jpeg,.pdf";

/** Pide una imagen de este equipo; `null` si se cancela. Hay que llamarla desde un clic. */
export function pickImage(): Promise<File | null> {
  return new Promise((done) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = IMAGE_FILES;
    input.addEventListener("change", () => done(input.files?.[0] ?? null), { once: true });
    input.addEventListener("cancel", () => done(null), { once: true });
    input.click();
  });
}
