// DS-11 item 7: apply a stored manual theme before the first paint (loaded by index.html in <head>).
// A file of its own, not an inline script: the CSP allows scripts from the app's origin only (NFR-14 FR 3).
(function () {
  try {
    var t = localStorage.getItem("ws-theme");
    if (t === "light" || t === "dark") document.documentElement.setAttribute("data-theme", t);
  } catch {
    // Storage unavailable (private mode, blocked): keep the system theme.
  }
  // Release ds, row B2: `?design=v1` or `?design=v2` opens the app in that design version (screenshots, gallery).
  // Only a known value is copied onto the root (over the default version written in index.html); nothing is stored. Names match DESIGN_QUERY_PARAM / DESIGNS in
  // @willowsum/ui (tested).
  try {
    var d = new URLSearchParams(location.search).get("design");
    if (d === "v1" || d === "v2") document.documentElement.setAttribute("data-design", d);
  } catch {
    // No URLSearchParams (very old browser): keep the default version.
  }
})();
