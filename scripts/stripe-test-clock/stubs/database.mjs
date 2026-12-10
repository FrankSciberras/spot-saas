// =============================================================================
// Stand-in for lib/supabase/server: a small in-memory database
// =============================================================================
// Supports the query shapes the billing code uses — select (with
// { count, head }), update, insert, eq / neq / not-is-null / gt / gte / lt /
// lte / in, single / maybeSingle — over plain arrays. The script reads and
// writes the rows directly through `db`.
// =============================================================================

/** @type {Record<'organizations' | 'vehicles' | 'plans', Record<string, any>[]>} */
export const db = {
  organizations: [],
  vehicles: [],
  plans: [],
};

function query(table) {
  const rows = (db[table] ??= []);
  const filters = [];
  let op = 'select';
  let values = null;
  let head = false;
  let count = false;

  const matching = () => rows.filter((r) => filters.every((f) => f(r)));
  const run = () => {
    if (op === 'update') {
      const hit = matching();
      hit.forEach((r) => Object.assign(r, values));
      return { data: null, error: null, count: hit.length };
    }
    if (op === 'insert') {
      const added = (Array.isArray(values) ? values : [values]).map((v) => ({ ...v }));
      rows.push(...added);
      return { data: added, error: null };
    }
    const hit = matching();
    return { data: head ? null : hit.map((r) => ({ ...r })), error: null, count: count ? hit.length : null };
  };

  const q = {
    select(_cols, opts = {}) {
      head = !!opts.head;
      count = !!opts.count;
      return q;
    },
    update(v) {
      op = 'update';
      values = v;
      return q;
    },
    insert(v) {
      op = 'insert';
      values = v;
      return q;
    },
    eq(col, val) {
      filters.push((r) => r[col] === val);
      return q;
    },
    neq(col, val) {
      filters.push((r) => r[col] !== val);
      return q;
    },
    in(col, vals) {
      filters.push((r) => vals.includes(r[col]));
      return q;
    },
    not(col, operator, val) {
      if (operator !== 'is' || val !== null) throw new Error(`test database: not(${col}, ${operator}) unsupported`);
      filters.push((r) => r[col] != null);
      return q;
    },
    gt(col, val) {
      filters.push((r) => r[col] != null && r[col] > val);
      return q;
    },
    gte(col, val) {
      filters.push((r) => r[col] != null && r[col] >= val);
      return q;
    },
    lt(col, val) {
      filters.push((r) => r[col] != null && r[col] < val);
      return q;
    },
    lte(col, val) {
      filters.push((r) => r[col] != null && r[col] <= val);
      return q;
    },
    async maybeSingle() {
      const { data, error } = run();
      return { data: data?.[0] ?? null, error };
    },
    async single() {
      const { data, error } = run();
      if (!data?.length) return { data: null, error: { message: 'no rows' } };
      return { data: data[0], error };
    },
    then(resolve, reject) {
      return Promise.resolve().then(run).then(resolve, reject);
    },
  };
  return q;
}

export function createAdminClient() {
  return { from: query };
}

export function createClient() {
  throw new Error('test-clock script: only the admin client is available');
}

export function createPublicClient() {
  throw new Error('test-clock script: only the admin client is available');
}
