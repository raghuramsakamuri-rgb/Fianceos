import type { Row, TableName } from "./schema";

/**
 * A deliberately small data-access interface. Every service in FinanceOS talks to the
 * database through this, which lets the same business logic run against:
 *  - Supabase/Postgres (user-scoped client, so Row Level Security is enforced), or
 *  - the local embedded store (development / offline demo mode).
 * Joins are done in TypeScript to keep both backends identical.
 */
export type FilterOp = "eq" | "neq" | "in" | "gt" | "gte" | "lt" | "lte" | "is" | "ilike";

export type Filter<T> = {
  [K in keyof T & string]: [K, FilterOp, unknown];
}[keyof T & string];

export interface ListOptions<T> {
  where?: Filter<T>[];
  order?: [keyof T & string, "asc" | "desc"][];
  limit?: number;
  offset?: number;
}

export interface Store {
  readonly kind: "local" | "supabase";
  list<T extends TableName>(table: T, opts?: ListOptions<Row<T>>): Promise<Row<T>[]>;
  findOne<T extends TableName>(table: T, where: Filter<Row<T>>[]): Promise<Row<T> | null>;
  getById<T extends TableName>(table: T, id: string): Promise<Row<T> | null>;
  count<T extends TableName>(table: T, where?: Filter<Row<T>>[]): Promise<number>;
  insert<T extends TableName>(table: T, rows: Partial<Row<T>> | Partial<Row<T>>[]): Promise<Row<T>[]>;
  update<T extends TableName>(table: T, where: Filter<Row<T>>[], patch: Partial<Row<T>>): Promise<Row<T>[]>;
  remove<T extends TableName>(table: T, where: Filter<Row<T>>[]): Promise<number>;
}

export class DbError extends Error {
  constructor(
    message: string,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "DbError";
  }
}

export function matchesFilter(row: Record<string, unknown>, [col, op, value]: [string, FilterOp, unknown]) {
  const v = row[col];
  switch (op) {
    case "eq":
      return v === value;
    case "neq":
      return v !== value;
    case "in":
      return Array.isArray(value) && value.includes(v);
    case "gt":
      return v !== null && v !== undefined && (v as number) > (value as number);
    case "gte":
      return v !== null && v !== undefined && (v as number) >= (value as number);
    case "lt":
      return v !== null && v !== undefined && (v as number) < (value as number);
    case "lte":
      return v !== null && v !== undefined && (v as number) <= (value as number);
    case "is":
      return value === null ? v === null || v === undefined : v === value;
    case "ilike": {
      if (typeof v !== "string" || typeof value !== "string") return false;
      const pattern = value
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        .replace(/%/g, ".*")
        .replace(/_/g, ".");
      return new RegExp(`^${pattern}$`, "i").test(v);
    }
  }
}
