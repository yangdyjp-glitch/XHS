export const compassBase = /^\/compass(?:\/|$)/.test(window.location.pathname) ? "/compass" : "";
export const inPortal = compassBase !== "";

export function compassPath(path: string) {
  return compassBase + path;
}

export function fetchCompass(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (inPortal) headers.set("X-TYAI-Request", "1");
  return fetch(compassPath(path), { credentials: "same-origin", ...init, headers });
}
