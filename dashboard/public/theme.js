// Runs in <head> before the page paints, so day mode never flashes dark first. A file, not
// inline, because the CSP allows only same-origin scripts. main.ts reads the result.
(function () {
  var theme;
  try {
    theme = localStorage.getItem("theme");
  } catch (e) {
    // storage unavailable: fall back to the system setting
  }
  if (theme !== "light" && theme !== "dark") {
    theme = matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]').content = theme === "light" ? "#e8edf5" : "#15171a";
})();
