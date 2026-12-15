import "server-only";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DbError, matchesFilter, type Filter, type ListOptions, type Store } from "./store";
import { TABLES_WITH_UPDATED_AT, type Row, type TableName, type Tables } from "./schema";

/**
 * Local embedded store: in-memory tables persisted to a JSON file.
 * Used when Supabase is not configured, so the full product runs on a laptop with no
 * credentials. NOT intended for production: there is no Row Level Security here, so
 * tenant isolation relies on the service-layer checks in src/lib/auth/context.ts
 * (which run in both modes). On serverless hosts the file lives in /tmp and is ephemeral.
 */
type Data = { [K in TableName]: Tables[K][] };

const UNIQUE_KEYS: Partial<Record<TableName, string[][]>> = {
  users: [["email"]],
  local_credentials: [["email"]],
  chart_of_accounts: [["business_id", "code"]],
  journal_entries: [["business_id", "entry_number"]],
  ca_firms: [["firm_code"]],
  ca_client_access: [["ca_firm_id", "business_id"]],
  notifications: [["dedupe_key"]],
  bank_transactions: [["bank_account_id", "dedupe_hash"]],
  platform_staff: [["user_id"], ["invited_email"]],
  service_plans: [["code"]],
  service_engagements: [["business_id"]],
  onboarding_items: [["business_id", "key"]],
  monthly_closes: [["business_id", "period"]],
  close_tasks: [["close_id", "key"]],
  tax_rule_versions: [["rule_key", "version"]],
  tax_estimates: [["business_id", "tax_year", "revision"]],
};

function dataDir() {
  if (process.env.LOCAL_DATA_DIR) return process.env.LOCAL_DATA_DIR;
  if (process.env.VERCEL) return "/tmp/financeos";
  return path.join(process.cwd(), ".data");
}

export function localUploadsDir() {
  return path.join(dataDir(), "uploads");
}

function emptyData(): Data {
  const tables: TableName[] = [
    "users",
    "local_credentials",
    "businesses",
    "business_members",
    "ca_firms",
    "ca_firm_members",
    "ca_client_access",
    "vendors",
    "customers",
    "chart_of_accounts",
    "documents",
    "extracted_document_data",
    "invoices",
    "payments",
    "journal_entries",
    "journal_entry_lines",
    "bank_accounts",
    "bank_transactions",
    "reconciliation_matches",
    "compliance_tasks",
    "document_requests",
    "audit_logs",
    "notifications",
    "agent_runs",
    "platform_staff",
    "service_plans",
    "service_engagements",
    "onboarding_items",
    "messages",
    "monthly_closes",
    "close_tasks",
    "review_requests",
    "review_comments",
    "tax_rule_versions",
    "tax_estimates",
    "tax_payments",
    "tds_credits",
    "integration_imports",
  ];
  return Object.fromEntries(tables.map((t) => [t, []])) as unknown as Data;
}

class LocalStore implements Store {
  readonly kind = "local" as const;
  private data: Data;
  private file: string;

  constructor() {
    const dir = dataDir();
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, "financeos.json");
    this.data = emptyData();
    if (fs.existsSync(this.file)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.file, "utf8")) as Partial<Data>;
        this.data = { ...emptyData(), ...parsed } as Data;
      } catch {
        // Corrupt file: keep a backup and start fresh rather than crash.
        fs.copyFileSync(this.file, `${this.file}.corrupt-${Date.now()}`);
      }
    }
  }

  private persist() {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file);
  }

  private table<T extends TableName>(t: T): Row<T>[] {
    // Tables added in a later release start empty in an older data file.
    if (!this.data[t]) (this.data as Record<string, unknown[]>)[t] = [];
    return this.data[t] as Row<T>[];
  }

  private filter<T extends TableName>(t: T, where: Filter<Row<T>>[] = []) {
    return this.table(t).filter((r) =>
      where.every((f) => matchesFilter(r as unknown as unknown as Record<string, unknown>, f as [string, never, unknown])),
    );
  }

  async list<T extends TableName>(t: T, opts: ListOptions<Row<T>> = {}) {
    let rows = this.filter(t, opts.where);
    if (opts.order?.length) {
      const order = opts.order;
      rows = [...rows].sort((a, b) => {
        for (const [col, dir] of order) {
          const av = (a as unknown as Record<string, unknown>)[col] as string | number | null;
          const bv = (b as unknown as Record<string, unknown>)[col] as string | number | null;
          if (av === bv) continue;
          if (av === null || av === undefined) return 1;
          if (bv === null || bv === undefined) return -1;
          const cmp = av < bv ? -1 : 1;
          return dir === "asc" ? cmp : -cmp;
        }
        return 0;
      });
    }
    const start = opts.offset ?? 0;
    const end = opts.limit !== undefined ? start + opts.limit : undefined;
    return structuredClone(rows.slice(start, end));
  }

  async findOne<T extends TableName>(t: T, where: Filter<Row<T>>[]) {
    const row = this.filter(t, where)[0];
    return row ? structuredClone(row) : null;
  }

  async getById<T extends TableName>(t: T, id: string) {
    return this.findOne(t, [["id", "eq", id] as Filter<Row<T>>]);
  }

  async count<T extends TableName>(t: T, where: Filter<Row<T>>[] = []) {
    return this.filter(t, where).length;
  }

  private checkUnique<T extends TableName>(t: T, row: Row<T>, ignoreId?: string) {
    for (const cols of UNIQUE_KEYS[t] ?? []) {
      const r = row as unknown as Record<string, unknown>;
      if (cols.some((c) => r[c] === null || r[c] === undefined)) continue;
      const clash = this.table(t).find(
        (o) =>
          (o as { id: string }).id !== ignoreId &&
          cols.every((c) => (o as unknown as Record<string, unknown>)[c] === r[c]),
      );
      if (clash) {
        const err = new Error(`duplicate key value violates unique constraint on ${t}(${cols.join(", ")})`);
        (err as Error & { code: string }).code = "23505";
        throw err;
      }
    }
  }

  // ── Ledger invariants: the same guarantees the Postgres triggers give in Supabase mode
  //    (0003_integrity_and_storage.sql), enforced at the data layer so that no code path —
  //    including a buggy one — can post an unbalanced entry or alter a posted one.
  private entryById(id: unknown) {
    return this.data.journal_entries.find((e) => e.id === id);
  }

  /** Demo businesses may be wiped and reseeded; a business already deleted is mid-reset. */
  private resettable(businessId: string) {
    const b = this.data.businesses.find((x) => x.id === businessId);
    return !b || b.is_demo;
  }

  private assertPostable(entryId: string, entryNumber: number) {
    const lines = this.data.journal_entry_lines.filter((l) => l.journal_entry_id === entryId);
    const dr = lines.reduce((s, l) => s + Math.round(Number(l.debit) * 100), 0);
    const cr = lines.reduce((s, l) => s + Math.round(Number(l.credit) * 100), 0);
    if (lines.length < 2) throw new DbError(`Journal entry ${entryNumber} has fewer than two lines and cannot be posted`);
    if (dr !== cr || dr === 0) throw new DbError(`Journal entry ${entryNumber} is not balanced (debits ${dr / 100}, credits ${cr / 100})`);
  }

  private assertLineValid(line: Record<string, unknown>) {
    const entry = this.entryById(line.journal_entry_id);
    if (!entry) throw new DbError("Journal line refers to a missing journal entry");
    if (entry.business_id !== line.business_id) throw new DbError("Line business does not match its journal entry");
    const account = this.data.chart_of_accounts.find((a) => a.id === line.account_id);
    if (!account || account.business_id !== line.business_id) throw new DbError("Account does not belong to this business");
    const dr = Number(line.debit);
    const cr = Number(line.credit);
    if (!(dr >= 0 && cr >= 0) || (dr > 0 && cr > 0) || (dr === 0 && cr === 0)) throw new DbError("A journal line must have either a positive debit or a positive credit");
  }

  private guardLedger(op: "insert" | "update" | "delete", t: TableName, before: Record<string, unknown> | null, after: Record<string, unknown> | null) {
    if (t === "journal_entries") {
      const prev = before as unknown as Row<"journal_entries"> | null;
      const next = after as unknown as Row<"journal_entries"> | null;
      if (op === "insert" && next?.status === "posted") throw new DbError("Journal entries must be created as drafts and posted once their lines exist");
      if (op === "delete" && prev?.status === "posted" && !this.resettable(prev.business_id)) throw new DbError("Posted journal entries cannot be deleted");
      if (op === "update" && prev && next) {
        if (prev.status === "posted") {
          const mutable = new Set(["reversed_by_entry_id", "updated_at"]);
          const changed = Object.keys(next).filter((k) => !mutable.has(k) && JSON.stringify((prev as unknown as Record<string, unknown>)[k]) !== JSON.stringify((next as unknown as Record<string, unknown>)[k]));
          if (changed.length) throw new DbError(`Posted journal entries are immutable; reverse or reclassify instead (attempted to change ${changed.join(", ")})`);
        } else if (next.status === "posted") {
          this.assertPostable(next.id, next.entry_number);
          const closed = this.data.monthly_closes.find((c) => c.business_id === next.business_id && c.period === next.entry_date.slice(0, 7) && c.status === "closed");
          if (closed) throw new DbError(`Period ${closed.period} is closed; entries dated in it cannot be posted`);
        }
      }
    }
    if (t === "journal_entry_lines") {
      const line = (after ?? before)!;
      const entry = this.entryById(line.journal_entry_id);
      if (entry?.status === "posted" && !this.resettable(entry.business_id)) throw new DbError("Lines of a posted journal entry cannot be changed");
      if (after) this.assertLineValid(after);
    }
  }

  async insert<T extends TableName>(t: T, input: Partial<Row<T>> | Partial<Row<T>>[]) {
    const now = new Date().toISOString();
    const rows = (Array.isArray(input) ? input : [input]).map((r) => {
      const row = { id: randomUUID(), created_at: now, ...r } as unknown as Record<string, unknown>;
      if (TABLES_WITH_UPDATED_AT.has(t) && !row.updated_at) row.updated_at = now;
      return row as unknown as Row<T>;
    });
    for (const row of rows) {
      this.checkUnique(t, row);
      this.guardLedger("insert", t, null, row as unknown as Record<string, unknown>);
    }
    this.table(t).push(...rows);
    this.persist();
    return structuredClone(rows);
  }

  async update<T extends TableName>(t: T, where: Filter<Row<T>>[], patch: Partial<Row<T>>) {
    const targets = this.filter(t, where);
    const now = new Date().toISOString();
    for (const row of targets) {
      const next = { ...row, ...patch } as Row<T>;
      if (TABLES_WITH_UPDATED_AT.has(t)) (next as unknown as Record<string, unknown>).updated_at = now;
      this.checkUnique(t, next, (row as { id: string }).id);
      this.guardLedger("update", t, row as unknown as Record<string, unknown>, next as unknown as Record<string, unknown>);
      Object.assign(row as object, next);
    }
    if (targets.length) this.persist();
    return structuredClone(targets);
  }

  async remove<T extends TableName>(t: T, where: Filter<Row<T>>[]) {
    const doomed = new Set(this.filter(t, where));
    if (!doomed.size) return 0;
    for (const row of doomed) this.guardLedger("delete", t, row as unknown as Record<string, unknown>, null);
    (this.data as Record<string, unknown[]>)[t] = this.table(t).filter((r) => !doomed.has(r));
    this.persist();
    return doomed.size;
  }
}

const globalForStore = globalThis as unknown as { __financeosLocalStore?: LocalStore };

export function getLocalStore(): Store {
  if (!globalForStore.__financeosLocalStore) {
    globalForStore.__financeosLocalStore = new LocalStore();
  }
  return globalForStore.__financeosLocalStore;
}
