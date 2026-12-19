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
    function syncPickers() {
      const selected = root.dataset.theme || "auto";
      pickers.forEach((picker) => {
        if (picker.type === "radio") picker.checked = picker.value === selected;
        else picker.value = selected;
      });
    }

    syncPickers();
    pickers.forEach((picker) => {
      picker.addEventListener("change", () => {
        applyTheme(picker.value);
        syncPickers();
        try {
          localStorage.setItem(key, picker.value);
        } catch (_) {
          // El cambio sigue vigente en la página aunque no pueda guardarse.
        }
      });
    });
  });
}());
