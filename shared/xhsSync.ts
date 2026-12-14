import { SNAPSHOT_DAYS } from "./enums.js";

export interface XhsDetailRow {
  section?: string;
  metric?: string;
  value?: string | number;
  extra?: string;
}

export interface XhsSnapshotInput {
  daysSincePublish: number;
  impression: number;
  view: number;
  likeCount: number;
  collect: number;
  commentCount: number;
  shareCount: number;
  coverClickRate: number | null;
}

const METRIC_ALIASES: Record<string, string[]> = {
  impression: ["曝光数", "曝光"],
  view: ["观看数", "阅读数", "观看", "阅读"],
  likeCount: ["点赞数", "点赞"],
  collect: ["收藏数", "收藏"],
  commentCount: ["评论数", "评论"],
  shareCount: ["分享数", "分享"],
};

function normalizeText(value: unknown): string {
  return String(value ?? "").trim();
}

function findRow(rows: XhsDetailRow[], aliases: string[]): XhsDetailRow | undefined {
  return rows.find((row) => aliases.includes(normalizeText(row.metric)));
}

function parseNumber(value: unknown): number {
  const normalized = normalizeText(value).replace(/,/g, "");
  const number = Number.parseFloat(normalized.replace(/[^\d.-]/g, ""));
  return Number.isFinite(number) ? number : 0;
}

function parseNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || normalizeText(value) === "") return null;
  const normalized = normalizeText(value).replace(/,/g, "");
  const number = Number.parseFloat(normalized.replace(/[^\d.-]/g, ""));
  return Number.isFinite(number) ? number : null;
}

export function syncTitle(title: string) {
  return Array.from(title.trim()).slice(0, 200).join("");
}

function parsePublication(raw: string): string | null {
  if (/^\d{10}(?:\d{3})?$/.test(raw)) {
    return new Date(Number(raw) * (raw.length === 10 ? 1000 : 1)).toISOString();
  }
  const value = raw.replace(/[年/月]/g, "-").replace(/日/g, " ").trim();
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s]+(\d{1,2}):(\d{1,2})(?::(\d{1,2})(\.\d+)?)?)?\s*(Z|[+-]\d\d:?\d\d)?$/i.exec(value);
  if (!match) return null;
  const [, y, m, d, h="0", min="0", sec="0", ms="", zone="+08:00"] = match;
  if (+m < 1 || +m > 12 || +d < 1 || +d > new Date(Date.UTC(+y,+m,0)).getUTCDate() ||
      +h > 23 || +min > 59 || +sec > 59) return null;
  const two = (n: string) => n.padStart(2, "0");
  const date = new Date(y+"-"+two(m)+"-"+two(d)+"T"+two(h)+":"+two(min)+":"+two(sec)+ms+zone);
  return Number.isFinite(+date) ? date.toISOString() : null;
}

export function parseXhsMetadata(rows: XhsDetailRow[]) {
  const title = normalizeText(findRow(rows, ["title", "标题", "笔记标题", "note_title"])?.value);
  const rawPublishedAt = normalizeText(findRow(rows, ["published_at", "发布时间", "publish_time", "publishedAt", "笔记发布时间", "发布日期"])?.value);
  const directCoverClickRate = parseNullableNumber(findRow(rows, ["封面点击率", "首图点击率"])?.value);

  const publishedAt = parsePublication(rawPublishedAt);

  return {
    title: title || null,
    publishedAt,
    directCoverClickRate,
  };
}

export function hasXhsTotals(rows: XhsDetailRow[]) {
  return [METRIC_ALIASES.impression, METRIC_ALIASES.view].every(aliases =>
    parseNullableNumber(findRow(rows, aliases)?.value) !== null);
}

export function syncMetadata(rows: XhsDetailRow[], post: { finalTitle: string; publishedAt: string | Date | null }) {
  const meta = parseXhsMetadata(rows);
  const usable = hasXhsDailyTrend(rows) || hasXhsTotals(rows);
  // Only fill a missing field if this fetch provided real metadata or metrics.
  if (!meta.title && !meta.publishedAt && !usable) throw new Error("创作者后台未返回笔记数据");
  const saved = post.finalTitle.trim();
  const title = meta.title || (saved !== "待同步" ? saved : "");
  const publishedAt = meta.publishedAt || (post.publishedAt && new Date(post.publishedAt).toISOString());
  if (!title || !publishedAt) throw new Error("未识别到标题或发布时间");
  return { title: syncTitle(title), publishedAt, usable };
}

function parseDailyTrend(rows: XhsDetailRow[], aliases: string[]): Record<string, number> {
  const entry = rows.find((row) => {
    const metric = normalizeText(row.metric);
    return aliases.some((alias) => metric === `按天/${alias}` || metric === `按日/${alias}`);
  });
  if (!entry?.extra) return {};

  const result: Record<string, number> = {};
  for (const part of String(entry.extra).split(" | ")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    const date = part.slice(0, separator).trim();
    const value = parseNullableNumber(part.slice(separator + 1));
    if (date && value !== null && value >= 0) result[date] = value;
  }
  return result;
}

export function hasXhsDailyTrend(rows: XhsDetailRow[]): boolean {
  const available = new Set(rows.filter((row) => {
    const metric = normalizeText(row.metric);
    return (metric.startsWith("按天/") || metric.startsWith("按日/")) && String(row.extra || "").includes("=");
  }).map((row) => normalizeText(row.metric).replace(/^按[天日]\//, "")));
  return METRIC_ALIASES.impression.some((alias) => available.has(alias))
    && METRIC_ALIASES.view.some((alias) => available.has(alias));
}

// A trend can be capped to a recent window. Missing dates must not be counted as zero.
export function coveredSnapshotDays(rows: XhsDetailRow[], published: string, due: number[], now = new Date()) {
  if (!hasXhsDailyTrend(rows)) {
    const age = Math.floor((now.getTime() - Date.parse(published)) / 86_400_000);
    const complete = Object.values(METRIC_ALIASES).every(aliases => {
      const value = parseNullableNumber(findRow(rows, aliases)?.value);
      return value !== null && value >= 0;
    });
    return complete ? due.filter(day => day === age) : [];
  }
  const fields = Object.values(METRIC_ALIASES).map(names => parseDailyTrend(rows, names));
  return due.filter(day => {
    for (let offset = 0; offset < day; offset++) {
      const key = toShanghaiDateKey(new Date(Date.parse(published) + offset * 86_400_000));
      if (fields.some(values => !Object.hasOwn(values, key))) return false;
    }
    return true;
  });
}

export function toShanghaiDateKey(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function computeXhsSnapshot(
  rows: XhsDetailRow[],
  publishedAt: string,
  targetDay: number,
): XhsSnapshotInput {
  const published = new Date(publishedAt);
  const result: Record<string, number> = {};
  const useDailyTrend = hasXhsDailyTrend(rows);

  for (const [field, aliases] of Object.entries(METRIC_ALIASES)) {
    let total = parseNumber(findRow(rows, aliases)?.value);
    if (useDailyTrend) {
      const daily = parseDailyTrend(rows, aliases);
      total = 0;
      for (let offset = 0; offset < targetDay; offset += 1) {
        const date = new Date(published.getTime() + offset * 86_400_000);
        total += daily[toShanghaiDateKey(date)] || 0;
      }
    }
    result[field] = Math.round(total);
  }

  const metadata = parseXhsMetadata(rows);
  const derivedRate = result.impression > 0 && result.view <= result.impression ? (result.view / result.impression) * 100 : null;

  return {
    daysSincePublish: targetDay,
    impression: result.impression || 0,
    view: result.view || 0,
    likeCount: result.likeCount || 0,
    collect: result.collect || 0,
    commentCount: result.commentCount || 0,
    shareCount: result.shareCount || 0,
    coverClickRate: useDailyTrend
      ? (derivedRate === null ? null : Number(derivedRate.toFixed(2)))
      : metadata.directCoverClickRate,
  };
}

export function getDueSnapshotDays(publishedAt: string, existingDays: number[], now = new Date()): number[] {
  const published = new Date(publishedAt);
  if (Number.isNaN(published.getTime())) return [];
  const age = Math.floor((now.getTime() - published.getTime()) / 86_400_000);
  const existing = new Set(existingDays);
  return SNAPSHOT_DAYS.filter((day) => age >= day && !existing.has(day));
}

export function syncPlan(post: { publishedAt: Date | string | null; coverImage: string | null; syncStatus: string },
  existingDays: number[], now = new Date()) {
  const missingDays = post.publishedAt ? getDueSnapshotDays(new Date(post.publishedAt).toISOString(), existingDays, now) : [];
  const needsMetadata = !post.publishedAt || post.syncStatus !== "synced" || !post.coverImage;
  return { missingDays, needsMetadata, pending: needsMetadata || missingDays.length > 0 };
}
