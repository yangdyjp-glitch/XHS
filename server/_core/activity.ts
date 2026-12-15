import { and, eq, getTableColumns, or, sql, type Table } from "drizzle-orm";
import { compassActivity, metricSnapshots, notes } from "../../drizzle/schema.js";
import { db } from "../db.js";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Entry = typeof compassActivity.$inferInsert;
type Ref = Omit<Entry, "action" | "actorId">;

// Only user-editable fields participate. Updating an automatic timestamp on
// its own should not turn a second click on Save into a new change.
export function changed(table: Table, patch: object) {
  const columns = getTableColumns(table);
  const conditions = Object.entries(patch).flatMap(([key, value]) => {
    const column = columns[key];
    if (!column || value === undefined) return [];
    return [sql`${column} IS DISTINCT FROM ${sql.param(value, column)}`];
  });
  return or(...conditions) ?? sql`false`;
}

export async function ensureActivityTable() {
  await db.transaction(async tx => {
    await tx.execute(sql`CREATE TABLE IF NOT EXISTS compass_activity (
      id serial PRIMARY KEY, kind text NOT NULL, entity_id integer NOT NULL,
      account_id integer, actor_id integer NOT NULL, action text NOT NULL,
      subject text NOT NULL, info text, snapshot_ids integer[],
      created_at timestamptz NOT NULL DEFAULT now()
    )`);
    await tx.execute(sql`CREATE INDEX IF NOT EXISTS compass_activity_time ON compass_activity (created_at)`);
  });
}

export function postRef(row: { id: number; accountId: number; finalTitle: string }): Ref {
  return { kind: "edit", entityId: row.id, accountId: row.accountId,
    subject: row.finalTitle && row.finalTitle !== "待同步" ? row.finalTitle : "帖子 #" + row.id };
}

export function operation(row: { id: number; accountId?: number | null }, subject: string): Ref {
  return { kind: "operation", entityId: row.id, accountId: row.accountId, subject };
}

export async function record(tx: Tx, actorId: number, action: string, ref: Ref) {
  await tx.insert(compassActivity).values({ ...ref, actorId, action });
}

// Use RETURNING so rollbacks and zero-row writes never create reminders.
export function tracked<Row>(actorId: number, action: string,
  write: (tx: Tx) => Promise<Row[]>, describe: (row: Row) => Ref) {
  return db.transaction(async tx => {
    const rows = await write(tx);
    if (rows.length) await tx.insert(compassActivity).values(
      rows.map(row => ({ ...describe(row), actorId, action }))
    );
    return rows;
  });
}

// Both the upload API and the manual form can overwrite the same snapshot.
// Lock the parent as applySync does, including on older installations without a unique constraint.
export function saveMetric(data: typeof metricSnapshots.$inferInsert) {
  return db.transaction(async tx => {
    const [post] = await tx.select({id: notes.id, finalTitle: notes.finalTitle, accountId: notes.accountId})
      .from(notes).where(eq(notes.id, data.noteId)).for("update");
    if (!post) throw new Error("帖子不存在");
    const [old] = await tx.select().from(metricSnapshots).where(and(
      eq(metricSnapshots.noteId, data.noteId),
      eq(metricSnapshots.daysSincePublish, data.daysSincePublish)
    )).limit(1);
    if (old && Object.entries(data).every(([key,value]) =>
      key === "recordedBy" || value === undefined || old[key as keyof typeof old] === value
    )) return { id: old.id, updated: true };
    const now = new Date();
    const [saved] = old
      ? await tx.update(metricSnapshots).set(data).where(eq(metricSnapshots.id, old.id)).returning({id:metricSnapshots.id})
      : await tx.insert(metricSnapshots).values({...data,createdAt:now}).returning({id:metricSnapshots.id});
    await record(tx, data.recordedBy, old ? "修改帖子指标" : "登记帖子数据", {
      ...postRef(post), kind: old ? "edit" : "snapshot", createdAt: now,
      snapshotIds: old ? null : [saved.id], info: "第 " + data.daysSincePublish + " 天快照",
    });
    return { id: saved.id, updated: !!old };
  });
}
