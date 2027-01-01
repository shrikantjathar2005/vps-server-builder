const networkFetch = window.fetch.bind(window);
const demoRoutes = new Set([
  "/api/dashboard/stats", "/api/excel-sheet/data", "/api/domains-sheet/data", "/api/users-sheet/data"
]);

window.fetch = (input, options) => {
  const url = new URL(typeof input === "string" ? input : input.url, location.href);
  const method = options?.method || input.method || "GET";
  if (url.origin !== location.origin || !url.pathname.startsWith("/api/")) {
    return networkFetch(input, options);
  }
  if (method === "GET" && demoRoutes.has(url.pathname)) {
    return networkFetch("./" + url.pathname.slice(1).replaceAll("/", "-") + ".json");
  }
  if (method === "GET" && url.pathname === "/api/profiles") {
    return Promise.resolve(Response.json([]));
  }
  return Promise.resolve(Response.json(
    { detail: "This action requires the local application." },
    { status: 403 }
  ));
};
