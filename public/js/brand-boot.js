// Runs in <head>, before the page's styles: picks the brand (?brand= in the URL, else the one viewed last)
// and loads that brand's theme straight away, so the page never flashes another brand's colours.
(function () {
  var id = "";
  try {
    id = new URLSearchParams(location.search).get("brand") || localStorage.getItem("stlBrand") || "";
  } catch (e) {}
  if (!/^[a-z0-9-]{1,48}$/.test(id)) id = "";
  window.STL_BRAND = id;
  var q = id ? "?brand=" + id : "";
  document.write('<link rel="stylesheet" href="/api/brand.css' + q + '"><link rel="icon" href="/api/brand/logo' + q + '">');
})();
