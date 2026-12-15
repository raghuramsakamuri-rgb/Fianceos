/**
 * POSTGRES: run the real demo seed against real Postgres (PGlite) with every migration,
 * through a Store adapter shaped like SupabaseStore with the service-role key (RLS bypassed).
 * Catches column names / check values / NOT NULLs that the schemaless local store accepts.
 */
import { expect, test, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.LOCAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "financeos-pg-"));
delete process.env.NEXT_PUBLIC_SUPABASE_URL;
delete process.env.OPENAI_API_KEY;
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, delete: () => {} }), headers: async () => new Map() }));
vi.mock("@/lib/storage", async (orig) => ({ ...(await orig<object>()), saveFile: async () => {} }));
const pg = vi.hoisted(() => ({ store: null as unknown }));
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<object>()), getAdminStore: () => pg.store }));
vi.mock("next/cache", () => ({ io: async () => {}, refresh: () => {}, revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {} }));

const MIGRATIONS = path.resolve(import.meta.dirname, "../supabase/migrations");

const STUB = `
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}'::jsonb, created_at timestamptz default now());
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create function auth.role() returns text language sql stable as $$ select 'service_role' $$;
create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean default false, file_size_limit bigint, allowed_mime_types text[], created_at timestamptz default now());
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text, owner uuid, created_at timestamptz default now());
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql immutable as $$ select string_to_array(name, '/') $$;
`;

test("demo seed runs against real Postgres", { timeout: 120_000 }, async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const raw = (v: string) => v;
  const db = new PGlite({ parsers: { 1082: raw, 1114: raw, 1184: raw, 1700: (v: string) => Number(v), 20: (v: string) => Number(v) } });
  await db.exec(STUB);
  // An account created before the migrations ran (the live project had one): the sign-up
  // trigger never fired for it, so 0007 must backfill its profile row.
  await db.exec(`insert into auth.users (email, raw_user_meta_data) values ('Early@FinanceOS.test', '{"full_name": "Early Signup"}')`);
  for (const f of fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    await db.exec(fs.readFileSync(path.join(MIGRATIONS, f), "utf8").replace(/^create extension[^;]*;/gim, ""));
  }
  // The API roles need table privileges: newer Supabase projects no longer grant them by
  // default, and without them every app query fails with "permission denied" (42501).
  const ungranted = (
    await db.query(`
      select c.relname, r.rolname from pg_class c cross join (values ('authenticated'), ('service_role')) r(rolname)
      cross join (values ('select'), ('insert'), ('update'), ('delete')) p(priv)
      where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and not has_table_privilege(r.rolname, c.oid, p.priv)`)
  ).rows;
  expect(ungranted).toEqual([]);
  const anonReadable = (
    await db.query(`select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and has_table_privilege('anon', oid, 'select')`)
  ).rows;
  expect(anonReadable).toEqual([]);
  const profiles = (await db.query(`select u.email, u.full_name from auth.users a left join public.users u on u.id = a.id`)).rows;
  expect(profiles).toEqual([{ email: "early@financeos.test", full_name: "Early Signup" }]);

  const types = new Map<string, Map<string, string>>();
  for (const r of (await db.query(`select table_name t, column_name c, data_type d from information_schema.columns where table_schema='public'`)).rows as { t: string; c: string; d: string }[]) {
    if (!types.has(r.t)) types.set(r.t, new Map());
    types.get(r.t)!.set(r.c, r.d);
  }
  const enc = (t: string, c: string, v: unknown) => {
    const ty = types.get(t)?.get(c);
    if (!ty) throw new Error(`column ${t}.${c} does not exist in Postgres`);
    if ((ty === "jsonb" || ty === "json") && v !== null && v !== undefined) return JSON.stringify(v);
    return v === undefined ? null : v;
  };
  const sqlWhere = (t: string, where: [string, string, unknown][] = [], params: unknown[]) =>
    where.length
      ? " where " +
        where
          .map(([c, op, v]) => {
            if (op === "is") return v === null ? `"${c}" is null` : `"${c}" is ${v ? "true" : "false"}`;
            if (op === "in") {
              params.push(v);
              return `"${c}" = any($${params.length})`;
            }
            params.push(enc(t, c, v));
            const o = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=", ilike: "ilike" }[op];
            return op === "neq" ? `"${c}" is distinct from $${params.length}` : `"${c}" ${o} $${params.length}`;
          })
          .join(" and ")
      : "";
  const writes: Record<string, number> = {};
  const store = {
    kind: "supabase" as const, // behave like SupabaseStore (DB triggers add owners/firm admins)
    async list(t: string, o: { where?: [string, string, unknown][]; order?: [string, string][]; limit?: number; offset?: number } = {}) {
      const p: unknown[] = [];
      let s = `select * from public.${t}` + sqlWhere(t, o.where, p);
      s += " order by " + (o.order?.length ? o.order.map(([c, d]) => `"${c}" ${d}`).join(", ") : "id");
      if (o.limit !== undefined) s += ` limit ${o.limit}`;
      if (o.offset) s += ` offset ${o.offset}`;
      return (await db.query(s, p)).rows;
    },
    async findOne(t: string, where: [string, string, unknown][]) {
      return (await store.list(t, { where, limit: 1 }))[0] ?? null;
    },
    async getById(t: string, id: string) {
      return store.findOne(t, [["id", "eq", id]]);
    },
    async count(t: string, where: [string, string, unknown][] = []) {
      const p: unknown[] = [];
      return ((await db.query(`select count(*)::int n from public.${t}` + sqlWhere(t, where, p), p)).rows[0] as { n: number }).n;
    },
    async insert(t: string, rows: Record<string, unknown> | Record<string, unknown>[]) {
      const out = [];
      for (const r of Array.isArray(rows) ? rows : [rows]) {
        const cols = Object.keys(r).filter((c) => r[c] !== undefined);
        const vals = cols.map((c) => enc(t, c, r[c]));
        try {
          out.push(...(await db.query(`insert into public.${t} (${cols.map((c) => `"${c}"`).join(",")}) values (${cols.map((_, i) => `$${i + 1}`).join(",")}) returning *`, vals)).rows);
        } catch (e) {
          throw new Error(`INSERT ${t}: ${(e as Error).message}\n  row: ${JSON.stringify(r).slice(0, 400)}`);
        }
        writes[t] = (writes[t] ?? 0) + 1;
      }
      return out;
    },
    async update(t: string, where: [string, string, unknown][], patch: Record<string, unknown>) {
      const cols = Object.keys(patch).filter((c) => patch[c] !== undefined);
      const p: unknown[] = cols.map((c) => enc(t, c, patch[c]));
      const set = cols.map((c, i) => `"${c}" = $${i + 1}`).join(", ");
      try {
        return (await db.query(`update public.${t} set ${set}` + sqlWhere(t, where, p) + " returning *", p)).rows;
      } catch (e) {
        throw new Error(`UPDATE ${t}: ${(e as Error).message}\n  patch: ${JSON.stringify(patch).slice(0, 400)}`);
      }
    },
    async remove(t: string, where: [string, string, unknown][]) {
      const p: unknown[] = [];
      return (await db.query(`delete from public.${t}` + sqlWhere(t, where, p), p)).affectedRows ?? 0;
    },
  };

  pg.store = store;
  const personas: Record<string, { id: string; email: string; full_name: string }> = {};
  for (const [k, name] of [["owner", "Demo User"], ["operator", "Priya Nair (demo operator)"], ["ca", "CA Kavya Iyer (demo reviewer)"], ["admin", "Arjun Mehta (demo admin)"]]) {
    const email = k === "owner" ? "demo@financeos.test" : `demo+${k}@financeos.test`;
    const r = await db.query(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [email, JSON.stringify({ full_name: name })]);
    personas[k] = { id: (r.rows[0] as { id: string }).id, email, full_name: name };
  }

  const { seedDemoBusiness } = await import("@/lib/demo/seed");
  const { seedManagedService, seedSecondClient, DEMO_PARTNER_FIRM_NAME } = await import("@/lib/demo/managed-seed");
  const { todayISO } = await import("@/lib/dates");
  const s = store as never;
  const today = todayISO();
  const acme = await seedDemoBusiness(s, personas.owner as never, today);
  const firm = await seedManagedService(s, personas as never, acme, today);
  const partner = firm ?? (await store.findOne("ca_firms", [["name", "eq", DEMO_PARTNER_FIRM_NAME]]));
  if (partner) await seedSecondClient(s, personas as never, partner as never, today);
  // idempotent second pass, as on a later demo login
  await seedManagedService(s, personas as never, acme, today);

  const q = async (sql: string) => (await db.query(sql)).rows;
  const unbalanced = await q(`select e.id from journal_entries e join journal_entry_lines l on l.journal_entry_id = e.id where e.status='posted' group by e.id having sum(l.debit) <> sum(l.credit)`);
  expect(unbalanced).toEqual([]);
  expect((await q(`select count(*)::int n from journal_entries where status='posted'`))[0]).toMatchObject({ n: expect.any(Number) });
  const owners = await q(`select b.name, count(m.*)::int n from businesses b left join business_members m on m.business_id=b.id and m.role='owner' group by b.name`);
  expect(owners).toContainEqual({ name: "Acme Commerce Pvt. Ltd.", n: 1 });
  expect(Object.keys(writes).length).toBeGreaterThan(25);
  expect(await q(`select count(*)::int n from service_engagements`)).toEqual([{ n: 2 }]);

  // 0008: the set-based read check must grant exactly what has_cap() grants, for every
  // persona, capability and business (it replaces has_cap in the SELECT policies).
  // Also cover a CA grant at a narrower level and a plain viewer member.
  await db.exec(`insert into auth.users (email) values ('viewer@financeos.test'), ('outsider@financeos.test')`);
  const extra = await q(`select id, email from auth.users where email in ('viewer@financeos.test', 'outsider@financeos.test')`);
  const viewer = (extra as { id: string; email: string }[]).find((u) => u.email.startsWith("viewer"))!;
  await db.query(`insert into business_members (business_id, user_id, role, status) values ($1, $2, 'viewer', 'active')`, [acme.id, viewer.id]);
  const users = [...Object.values(personas).map((u) => u.id), ...(extra as { id: string }[]).map((u) => u.id)];
  for (const uid of users) {
    await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid]);
    for (const cap of ["view", "upload", "edit", "approve", "manage"]) {
      const [row] = (await db.query(
        `select coalesce(array(select b.id from businesses b where public.has_cap(b.id, $1) order by b.id), '{}') as old,
                coalesce(array(select x from unnest(public.my_business_ids($1)) x order by x), '{}') as new`,
        [cap],
      )).rows as { old: string[]; new: string[] }[];
      expect({ uid, cap, ids: row.new }).toEqual({ uid, cap, ids: row.old });
    }
  }
  await db.query(`select set_config('request.jwt.claim.sub', '', false)`);
});
