import { and, eq } from "drizzle-orm";
import { accounts, observerAccountAssignments } from "../drizzle/schema.js";
import { db } from "./db.js";

export type AccountAccessUser = { id: number; role: string };

export async function getAccessibleAccountIds(user: AccountAccessUser): Promise<number[]> {
  if (user.role === "leader") {
    return (await db
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.status, "active")))
      .map((account) => account.id);
  }

  if (user.role === "observer") {
    return (await db
      .select({ id: accounts.id })
      .from(observerAccountAssignments)
      .innerJoin(accounts, eq(observerAccountAssignments.accountId, accounts.id))
      .where(and(
        eq(observerAccountAssignments.userId, user.id),
        eq(accounts.status, "active"),
      )))
      .map((account) => account.id);
  }

  return (await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.ownerId, user.id), eq(accounts.status, "active"))))
    .map((account) => account.id);
}
