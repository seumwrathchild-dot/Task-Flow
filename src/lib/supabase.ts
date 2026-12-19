// Server-proxied tracker client — keeps all Supabase credentials and gateway secrets strictly on the server.
async function trackerApi(payload: Record<string, unknown>) {
  const response = await fetch('/api/tracker', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const value = await response.json();
  if (!response.ok && !value.error) {
    value.error = { message: 'The request could not be completed.' };
  }
  return value;
}

class TrackerQuery {
  private body: {
    action: string;
    table: string;
    op: string;
    columns?: string;
    values?: unknown;
    filters: Array<{ c: string; v: unknown; op: string }>;
    orders: Array<{ c: string; asc: boolean }>;
    limit?: number;
    single?: boolean;
  };

  constructor(table: string) {
    this.body = { action: 'query', table, op: 'select', filters: [], orders: [] };
  }

  select(columns?: string) {
    this.body.columns = columns;
    return this;
  }

  insert(values: unknown) {
    this.body.op = 'insert';
    this.body.values = values;
    return this;
  }

  update(values: unknown) {
    this.body.op = 'update';
    this.body.values = values;
    return this;
  }

  delete() {
    this.body.op = 'delete';
    return this;
  }

  eq(c: string, v: unknown) {
    this.body.filters.push({ c, v, op: 'eq' });
    return this;
  }

  contains(c: string, v: unknown) {
    this.body.filters.push({ c, v, op: 'contains' });
    return this;
  }

  in(c: string, v: unknown) {
    this.body.filters.push({ c, v, op: 'in' });
    return this;
  }

  order(c: string, o: { ascending?: boolean } = {}) {
    this.body.orders.push({ c, asc: o.ascending !== false });
    return this;
  }

  limit(n: number) {
    this.body.limit = n;
    return this;
  }

  maybeSingle() {
    this.body.single = true;
    return this;
  }

  single() {
    this.body.single = true;
    return this;
  }

  then<TResult1 = any, TResult2 = never>(
    onfulfilled?: ((value: any) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null,
  ) {
    return trackerApi(this.body).then(onfulfilled, onrejected);
  }
}

export const supabase = {
  from: (table: string) => new TrackerQuery(table),
  rpc: (fn: string, args?: Record<string, unknown>) => trackerApi({ action: 'rpc', fn, args }),
  storage: {
    from: (_bucket: string) => ({
      upload: async (_filePath?: string, _file?: unknown, _options?: unknown) => ({
        data: null,
        error: { message: 'Use /api/tracker action "upload" for authenticated attachments.' },
      }),
      getPublicUrl: (filePath: string) => ({ data: { publicUrl: filePath } }),
    }),
  },
};

export const APP_VERSION = 'Sites v5.6';
export const APP_VERSION_DATE = '2026-10-30';
