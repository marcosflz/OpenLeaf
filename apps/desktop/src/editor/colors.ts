// Colores de LaTeX en CSS.

/** Colores con nombre de `xcolor`, que no siempre coinciden con los de CSS. */
export const XCOLOR: Record<string, string> = {
  yellow: "#FFFF00",
  green: "#00FF00",
  cyan: "#00FFFF",
  magenta: "#FF00FF",
  pink: "#FFBFBF",
  lime: "#BFFF00",
  orange: "#FF8000",
  lightgray: "#BFBFBF",
  red: "#FF0000",
  blue: "#0000FF",
  black: "#000000",
  white: "#FFFFFF",
  gray: "#808080",
  darkgray: "#404040",
  brown: "#BF8040",
  olive: "#808000",
  purple: "#BF0040",
  teal: "#008080",
  violet: "#800080",
};

export const cssColor = (value: string) => XCOLOR[value] ?? value;
