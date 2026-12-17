import { type Theme, webDarkTheme, webLightTheme } from "@fluentui/react-components";

const font = `"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif`;

export const light: Theme = { ...webLightTheme, fontFamilyBase: font };

/** Acento claro sobre gris oscuro, como Office. */
export const dark: Theme = {
  ...webDarkTheme,
  fontFamilyBase: font,
  colorBrandBackground: "#6cb0f5",
  colorBrandBackgroundHover: "#86bff8",
  colorBrandBackgroundPressed: "#559de4",
  colorNeutralForegroundOnBrand: "#0a1a2b",
  colorCompoundBrandBackground: "#6cb0f5",
  colorCompoundBrandBackgroundHover: "#86bff8",
  colorCompoundBrandBackgroundPressed: "#559de4",
};
