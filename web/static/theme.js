(function () {
  "use strict";

  const key = "linbpq_theme";
  const root = document.documentElement;
  const systemDark = matchMedia("(prefers-color-scheme: dark)");

  function applyTheme(theme) {
    if (theme === "dark" || theme === "light") {
      root.dataset.theme = theme;
    } else {
      delete root.dataset.theme;
    }
    root.dataset.colorScheme = root.dataset.theme || (systemDark.matches ? "dark" : "light");
  }

  let preferredTheme;
  try {
    preferredTheme = localStorage.getItem(key);
  } catch (_) {
    // El tema automático sigue disponible si el navegador bloquea el almacenamiento.
  }
  applyTheme(preferredTheme);
  systemDark.addEventListener("change", () => {
    if (!root.dataset.theme) applyTheme("auto");
  });

  document.addEventListener("DOMContentLoaded", () => {
    const pickers = document.querySelectorAll("[data-theme-picker]");
    pickers.forEach((picker) => {
      picker.value = root.dataset.theme || "auto";
      picker.addEventListener("change", () => {
        applyTheme(picker.value);
        pickers.forEach((control) => { control.value = picker.value; });
        try {
          localStorage.setItem(key, picker.value);
        } catch (_) {
          // El cambio sigue vigente en la página aunque no pueda guardarse.
        }
      });
    });
  });
}());
