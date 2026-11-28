/**
 * "Open as DataFrame": the notebook code that reads a table or a query of the
 * explorer into a DataFrame, through `jupyterlab_db_explorer.kernel`, and the drag
 * data of a table row. Other extensions use both without importing this
 * package: they read the drag data under `TABLE_MIME`, and run the command
 * `sql:open-as-dataframe` or write the same Python themselves (README).
 */

/** The MIME type of a table dragged from the explorer's tree. */
export const TABLE_MIME = 'application/x-jupyterlab-db-explorer-table+json';

/** The rows a table's DataFrame reads unless the code says otherwise. */
export const DEFAULT_LIMIT = 10000;

/**
 * The library of a frame unless the "DataFrame library" setting or the caller
 * names another: "polars", or any other backend of narwhals, such as "pyarrow".
 */
export const DEFAULT_BACKEND = 'pandas';

/** A table of the explorer: the connection's name and the levels above it. */
export interface ITableRef {
  /** The connection's name in the panel. */
  connection: string;
  /** Only for connections with a catalog level (Trino, StarRocks, PostgreSQL
   *  and SQL Server without a default database). */
  catalog?: string;
  schema?: string;
  table: string;
  /** The connection's type, a `ConnType`. */
  dialect?: number | string;
}

/** A query on a connection, as the SQL console runs it. */
export interface IQueryRef {
  connection: string;
  sql: string;
  /** The database the console connects to in place of the default. */
  database?: string;
}

export type DataFrameSource = ITableRef | IQueryRef;

/** A Python string literal: the escapes of JSON are valid in Python. */
export function pyString(value: string): string {
  return JSON.stringify(value);
}

const KEYWORDS = new Set(
  (
    'False None True and as assert async await break class continue def del ' +
    'elif else except finally for from global if import in is lambda ' +
    'nonlocal not or pass raise return try while with yield'
  ).split(' ')
);

/** The name of a table's frame: the table's name as a Python identifier. */
export function frameName(table: string): string {
  let name = table
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!name) {
    return 'df';
  }
  if (/^[0-9]/.test(name)) {
    name = `t_${name}`;
  }
  return KEYWORDS.has(name) ? `${name}_` : name;
}

/**
 * The statement without the comment lines and blank lines before it, such as
 * the `-- conn:` line that a SQL console starts with.
 */
function statement(sql: string): string {
  const lines = sql.replace(/\r\n?/g, '\n').split('\n');
  const first = lines.findIndex(line => {
    const text = line.trim();
    return text !== '' && !text.startsWith('--');
  });
  return first === -1 ? '' : lines.slice(first).join('\n').trim();
}

/** A query as a Python literal: one string per line, joined by Python. */
function pySql(sql: string): string {
  const lines = statement(sql).split('\n');
  return lines
    .map((line, i) => pyString(i < lines.length - 1 ? `${line}\n` : line))
    .join('\n');
}

/** A call, on one line when it is short, one argument per line otherwise. */
function call(name: string, args: string[]): string {
  const flat = `${name}(${args.join(', ')})`;
  if (flat.length <= 79 && !args.some(arg => arg.includes('\n'))) {
    return flat;
  }
  const lines = args.map(arg => '    ' + arg.split('\n').join('\n    ') + ',');
  return `${name}(\n${lines.join('\n')}\n)`;
}

/**
 * The cell that reads a table or a query into a frame of the library that
 * `backend` names, `DEFAULT_BACKEND` unless given. A table reads at most
 * `limit` rows, `DEFAULT_LIMIT` unless given, and all of them with `null`.
 */
export function dataframeCode(
  source: DataFrameSource,
  options: { limit?: number | null; name?: string; backend?: string } = {}
): string {
  const backend = `backend=${pyString(options.backend ?? DEFAULT_BACKEND)}`;
  if ('sql' in source) {
    const args = [pyString(source.connection), pySql(source.sql)];
    if (source.database) {
      args.push(`database=${pyString(source.database)}`);
    }
    args.push(backend);
    const name = options.name ?? 'df';
    return (
      'from jupyterlab_db_explorer.kernel import read_sql\n\n' +
      `${name} = ${call('read_sql', args)}`
    );
  }
  const args = [pyString(source.connection), pyString(source.table)];
  if (source.schema) {
    args.push(`schema=${pyString(source.schema)}`);
  }
  if (source.catalog) {
    args.push(`catalog=${pyString(source.catalog)}`);
  }
  const limit = options.limit === undefined ? DEFAULT_LIMIT : options.limit;
  if (limit !== null) {
    args.push(`limit=${String(limit).replace(/\B(?=(\d{3})+$)/g, '_')}`);
  }
  args.push(backend);
  const name = options.name ?? frameName(source.table);
  return (
    'from jupyterlab_db_explorer.kernel import read_table\n\n' +
    `${name} = ${call('read_table', args)}`
  );
}

/** A table's name as the panel's "Copy name" writes it. */
export function qualifiedName(ref: ITableRef): string {
  return [ref.catalog, ref.schema, ref.table].filter(Boolean).join('.');
}

/**
 * The drag data of a table row: the reference as JSON under `TABLE_MIME`,
 * and the qualified name as text, which a code cell or a SQL console takes.
 */
export function setTableDrag(data: DataTransfer, ref: ITableRef): void {
  data.setData(TABLE_MIME, JSON.stringify(ref));
  data.setData('text/plain', qualifiedName(ref));
  data.effectAllowed = 'copy';
}
