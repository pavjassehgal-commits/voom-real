/**
 * Read-only PostgREST-shaped client over a REAL PGlite database, for the
 * admin report tests. It implements exactly the filter-builder subset that
 * `lib/admin/data/source.ts` declares (select with count/head, eq, in, is,
 * not-is, gte, lt, ilike, order, limit, range) and translates each call to
 * parameterized SQL, so the reports run against the repository's actual
 * migrations, constraints and data types.
 *
 * Queries run as `service_role` (the role the production admin client uses),
 * so a missing grant fails here the way it would in production.
 *
 * Every query is recorded (table, columns, head) so tests can prove which
 * tables and columns the dashboard touched. Writes are not implemented.
 */

const IDENT = /^[a-z_][a-z0-9_]*$/;

function ident(name) {
  if (!IDENT.test(name)) throw new Error(`unsafe identifier in test adapter: ${name}`);
  return `"${name}"`;
}

export function createReportDb(db, { log = [], failTables = {} } = {}) {
  function from(table) {
    return {
      select(columns, options = {}) {
        if (columns.trim() === "*" || columns.includes("*")) throw new Error("select * is not allowed");
        const cols = columns.split(",").map((c) => c.trim());
        const filters = [];
        const params = [];
        const orders = [];
        let limit = null;
        let offset = null;
        const add = (sqlFor) => {
          filters.push(sqlFor);
          return builder;
        };
        const param = (value) => {
          params.push(value);
          return `$${params.length}`;
        };
        const builder = {
          eq: (c, v) => add(() => `${ident(c)} = ${param(v)}`),
          in: (c, vs) => add(() => (vs.length === 0 ? "false" : `${ident(c)} in (${vs.map((v) => param(v)).join(",")})`)),
          is: (c, v) => {
            if (v !== null) throw new Error("adapter: is() supports null only");
            return add(() => `${ident(c)} is null`);
          },
          not: (c, op, v) => {
            if (op !== "is" || v !== null) throw new Error("adapter: not() supports is null only");
            return add(() => `${ident(c)} is not null`);
          },
          gte: (c, v) => add(() => `${ident(c)} >= ${param(v)}`),
          lt: (c, v) => add(() => `${ident(c)} < ${param(v)}`),
          ilike: (c, v) => add(() => `${ident(c)} ilike ${param(v)}`),
          order: (c, { ascending }) => {
            orders.push(`${ident(c)} ${ascending ? "asc" : "desc"} nulls last`);
            return builder;
          },
          limit: (n) => {
            limit = n;
            return builder;
          },
          range: (a, b) => {
            offset = a;
            limit = b - a + 1;
            return builder;
          },
          then(onFulfilled, onRejected) {
            return run().then(onFulfilled, onRejected);
          },
        };
        async function run() {
          log.push({ table, columns: cols, head: Boolean(options.head) });
          if (failTables[table]) return { data: null, error: failTables[table], count: null };
          params.length = 0;
          const where = filters.length ? ` where ${filters.map((f) => f()).join(" and ")}` : "";
          try {
            await db.exec("set role service_role");
            if (options.head) {
              const { rows } = await db.query(`select count(*)::int as n from public.${ident(table)}${where}`, params);
              return { data: null, error: null, count: rows[0].n };
            }
            let sql = `select ${cols.map(ident).join(",")} from public.${ident(table)}${where}`;
            if (orders.length) sql += ` order by ${orders.join(", ")}`;
            if (limit !== null) sql += ` limit ${Number(limit)}`;
            if (offset !== null) sql += ` offset ${Number(offset)}`;
            const { rows } = await db.query(sql, params);
            // PostgREST returns timestamptz as ISO strings.
            const data = rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v])));
            return { data, error: null, count: options.count === "exact" ? data.length : null };
          } catch (error) {
            return { data: null, error: { code: error.code ?? "ADAPTER", message: error.message }, count: null };
          } finally {
            await db.exec("reset role");
          }
        }
        return builder;
      },
    };
  }
  return { from, log };
}

/** Auth directory backed by the scaffold's auth.users table. */
export function createAuthDirectory(db, { fail = false } = {}) {
  return {
    async totalUsers() {
      if (fail) return null;
      const { rows } = await db.query("select count(*)::int as n from auth.users");
      return rows[0].n;
    },
    async createdAt(ids) {
      const out = new Map();
      if (fail || ids.length === 0) return out;
      const { rows } = await db.query("select id, created_at from auth.users where id = any($1)", [ids]);
      for (const row of rows) out.set(row.id, new Date(row.created_at).toISOString());
      return out;
    },
  };
}
