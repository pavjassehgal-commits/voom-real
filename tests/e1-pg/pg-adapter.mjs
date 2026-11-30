// Minimal PostgREST-like adapter over a real `pg` connection (test only).
//
// Lets the real application modules run against real migrations as
// `service_role`. `hooks` let a test interleave a concurrent, committed write
// between two of the application's own database calls.

/** Minimal supabase-js stand-in: rpc() with named args, from().select().eq(). */
export function adapter(client, hooks = {}) {
  const retCache = new Map();
  async function isComposite(fn) {
    if (!retCache.has(fn)) {
      const { rows } = await client.query(
        "select t.typtype = 'c' c from pg_proc p join pg_type t on t.oid = p.prorettype join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=$1 limit 1",
        [fn],
      );
      if (!rows[0]) throw new Error(`unknown function ${fn}`);
      retCache.set(fn, rows[0].c);
    }
    return retCache.get(fn);
  }
  const run = async (name, args) => {
    if (hooks.beforeRpc) await hooks.beforeRpc(name, args);
    const keys = Object.keys(args ?? {});
    const named = keys.map((k, i) => `${k} => $${i + 1}`).join(", ");
    const values = keys.map((k) => {
      const v = args[k];
      return v !== null && typeof v === "object" ? JSON.stringify(v) : v;
    });
    try {
      const sql = (await isComposite(name))
        ? `select to_jsonb(t) r from public.${name}(${named}) t`
        : `select to_jsonb(public.${name}(${named})) r`;
      const { rows } = await client.query(sql, values);
      const result = { data: rows[0]?.r ?? null, error: null };
      if (hooks.afterRpc) await hooks.afterRpc(name, args, result);
      return result;
    } catch (error) {
      return { data: null, error: { message: error.message, code: error.code } };
    }
  };
  return {
    rpc(name, args) {
      const p = run(name, args);
      return { then: (res, rej) => p.then(res, rej), single: () => p };
    },
    from(table) {
      const filters = [];
      let cols = "*";
      let lim = null;
      const q = {
        select(c) { cols = c ?? "*"; return q; },
        eq(c, v) { filters.push([c, "=", v]); return q; },
        neq(c, v) { filters.push([c, "<>", v]); return q; },
        in(c, v) { filters.push([c, "= any", v]); return q; },
        order() { return q; },
        limit(n) { lim = n; return q; },
        async exec() {
          const where = filters.map(([c, op], i) => (op === "= any" ? `${c} = any($${i + 1})` : `${c} ${op} $${i + 1}`)).join(" and ");
          const list = cols === "*" ? "*" : cols.split(",").map((c) => c.trim()).join(", ");
          try {
            const { rows } = await client.query(`select ${list} from public.${table}${where ? ` where ${where}` : ""}${lim ? ` limit ${Number(lim)}` : ""}`, filters.map(([, , v]) => v));
            return { data: rows, error: null };
          } catch (error) {
            return { data: null, error: { message: error.message } };
          }
        },
        async maybeSingle() { const r = await q.exec(); return { data: r.data?.[0] ?? null, error: r.error }; },
        then(res, rej) { return q.exec().then(res, rej); },
      };
      return q;
    },
  };
}
