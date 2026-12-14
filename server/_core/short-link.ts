import { extractXhsNoteId, isSupportedXhsNoteUrl, xhsShortLink } from "../../shared/url.js";

// Only read a single redirect header from the fixed share host. No cookies,
// redirected requests, user-supplied queries or signed targets are retained.
export async function resolveSharedNote(raw: string, request = fetch): Promise<string | null> {
  if (isSupportedXhsNoteUrl(raw)) return extractXhsNoteId(raw);
  const url = xhsShortLink(raw);
  if (!url) return null;
  const response = await request(url, {
    method: "GET", redirect: "manual", credentials: "omit", signal: AbortSignal.timeout(15000),
  });
  try {
    const location = response.headers.get("location");
    if (!location || ![301, 302, 303, 307, 308].includes(response.status)) return null;
    const dest = new URL(location, url);
    if (dest.username || dest.password || dest.port || !/^https?:$/.test(dest.protocol)) return null;
    return isSupportedXhsNoteUrl(dest.href) ? extractXhsNoteId(dest.href) : null;
  } finally {
    await response.body?.cancel().catch(() => {});
  }
}
