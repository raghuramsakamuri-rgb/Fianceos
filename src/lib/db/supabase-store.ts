import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DbError, type Filter, type ListOptions, type Store } from "./store";
import type { Row, TableName } from "./schema";

/* eslint-disable @typescript-eslint/no-explicit-any -- supabase-js builder generics are untyped here by design */

type AnyBuilder = any;

function applyFilters(q: AnyBuilder, where: [string, string, unknown][] = []) {
  for (const [col, op, value] of where) {
    switch (op) {
      case "eq":
        q = q.eq(col, value);
        break;
      case "neq":
        q = q.neq(col, value);
        break;
      case "in":
        q = q.in(col, value as unknown[]);
        break;
      case "gt":
        q = q.gt(col, value);
        break;
      case "gte":
        q = q.gte(col, value);
        break;
      case "lt":
        q = q.lt(col, value);
        break;
      case "lte":
        q = q.lte(col, value);
        break;
      case "is":
        q = q.is(col, value);
        break;
      case "ilike":
        q = q.ilike(col, value as string);
        break;
    }
  }
  return q;
}

function fail(error: { message: string; code?: string } | null) {
  if (error) throw new DbError(error.message, error.code);
}

/**
 * Supabase-backed store. When constructed with the user-scoped client (anon key + the
 * user's session cookie), every query is subject to the Row Level Security policies in
 * supabase/migrations/0002_rls.sql — the database itself refuses cross-tenant access.
 */
export class SupabaseStore implements Store {
  readonly kind = "supabase" as const;
  constructor(private readonly client: SupabaseClient) {}

  async list<T extends TableName>(t: T, opts: ListOptions<Row<T>> = {}) {
    // PostgREST caps rows per request (default 1000); page through to get everything.
    const pageSize = 1000;
    const wanted = opts.limit;
    let offset = opts.offset ?? 0;
    const out: Row<T>[] = [];
    for (;;) {
      const take = wanted !== undefined ? Math.min(pageSize, wanted - out.length) : pageSize;
      if (take <= 0) break;
      let q: AnyBuilder = this.client.from(t).select("*");
      q = applyFilters(q, opts.where as [string, string, unknown][]);
      for (const [col, dir] of opts.order ?? []) q = q.order(col, { ascending: dir === "asc" });
      if (!opts.order?.length) q = q.order("id", { ascending: true });
      q = q.range(offset, offset + take - 1);
      const { data, error } = await q;
      fail(error);
      out.push(...((data ?? []) as Row<T>[]));
      if (!data || data.length < take) break;
      offset += take;
    }
    return out;
  }

  async findOne<T extends TableName>(t: T, where: Filter<Row<T>>[]) {
    const rows = await this.list(t, { where, limit: 1 });
    return rows[0] ?? null;
  }

  async getById<T extends TableName>(t: T, id: string) {
    return this.findOne(t, [["id", "eq", id] as Filter<Row<T>>]);
  }

  async count<T extends TableName>(t: T, where: Filter<Row<T>>[] = []) {
    let q: AnyBuilder = this.client.from(t).select("id", { count: "exact", head: true });
    q = applyFilters(q, where as [string, string, unknown][]);
    const { count, error } = await q;
    fail(error);
    return count ?? 0;
  }

  async insert<T extends TableName>(t: T, rows: Partial<Row<T>> | Partial<Row<T>>[]) {
    const { data, error } = await (this.client.from(t) as AnyBuilder).insert(rows).select("*");
    fail(error);
    return (data ?? []) as Row<T>[];
  }

  async update<T extends TableName>(t: T, where: Filter<Row<T>>[], patch: Partial<Row<T>>) {
    if (!where.length) throw new DbError("Refusing to update without a filter");
    let q: AnyBuilder = (this.client.from(t) as AnyBuilder).update(patch);
    q = applyFilters(q, where as [string, string, unknown][]);
    const { data, error } = await q.select("*");
    fail(error);
    return (data ?? []) as Row<T>[];
  }

  async remove<T extends TableName>(t: T, where: Filter<Row<T>>[]) {
    if (!where.length) throw new DbError("Refusing to delete without a filter");
    let q: AnyBuilder = (this.client.from(t) as AnyBuilder).delete();
    q = applyFilters(q, where as [string, string, unknown][]);
    const { data, error } = await q.select("id");
    fail(error);
    return (data ?? []).length;
  }
}
