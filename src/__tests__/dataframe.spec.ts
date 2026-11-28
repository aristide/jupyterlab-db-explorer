import {
  TABLE_MIME,
  dataframeCode,
  frameName,
  pyString,
  qualifiedName,
  setTableDrag
} from '../dataframe';

describe('Open as DataFrame', () => {
  it('writes the cell that reads a table, with the default limit', () => {
    expect(
      dataframeCode({
        connection: 'warehouse',
        schema: 'sales',
        table: 'Orders'
      })
    ).toBe(
      'from jupyterlab_db_explorer.kernel import read_table\n\n' +
        'orders = read_table(\n' +
        '    "warehouse",\n' +
        '    "Orders",\n' +
        '    schema="sales",\n' +
        '    limit=10_000,\n' +
        '    backend="pandas",\n' +
        ')'
    );
  });

  it('names the catalog, and reads every row with a null limit', () => {
    expect(
      dataframeCode(
        { connection: 'lake', catalog: 'hive', schema: 'raw', table: 'events' },
        { limit: null }
      )
    ).toBe(
      'from jupyterlab_db_explorer.kernel import read_table\n\n' +
        'events = read_table("lake", "events", schema="raw", catalog="hive", backend="pandas")'
    );
  });

  it('writes the library of the frame that the options name', () => {
    expect(
      dataframeCode(
        { connection: 'clinic', table: 'sites' },
        { backend: 'polars' }
      )
    ).toBe(
      'from jupyterlab_db_explorer.kernel import read_table\n\n' +
        'sites = read_table("clinic", "sites", limit=10_000, backend="polars")'
    );
  });

  it('writes a query one line per string, with the database of the console', () => {
    expect(
      dataframeCode({
        connection: 'warehouse',
        sql: 'SELECT *\r\nFROM sales.orders\nWHERE note = "a\\b"',
        database: 'shop'
      })
    ).toBe(
      'from jupyterlab_db_explorer.kernel import read_sql\n\n' +
        'df = read_sql(\n' +
        '    "warehouse",\n' +
        '    "SELECT *\\n"\n' +
        '    "FROM sales.orders\\n"\n' +
        '    "WHERE note = \\"a\\\\b\\"",\n' +
        '    database="shop",\n' +
        '    backend="pandas",\n' +
        ')'
    );
  });

  it('leaves out the comment lines before a query, as a SQL console starts with', () => {
    expect(
      dataframeCode({
        connection: 'clinic',
        sql: '-- conn: clinic\n\n\nSELECT *\nFROM "sites" t LIMIT 200\n\n'
      })
    ).toBe(
      'from jupyterlab_db_explorer.kernel import read_sql\n\n' +
        'df = read_sql(\n' +
        '    "clinic",\n' +
        '    "SELECT *\\n"\n' +
        '    "FROM \\"sites\\" t LIMIT 200",\n' +
        '    backend="pandas",\n' +
        ')'
    );
  });

  it('turns a table name into a Python name', () => {
    expect(frameName('Order Items')).toBe('order_items');
    expect(frameName('2024_sales')).toBe('t_2024_sales');
    expect(frameName('class')).toBe('class_');
    expect(frameName('数据')).toBe('df');
  });

  it('quotes a string as Python reads it', () => {
    expect(pyString('it\'s "x"\n')).toBe('"it\'s \\"x\\"\\n"');
  });

  it('drags a table as JSON under its MIME type, and as its qualified name', () => {
    const data = new Map<string, string>();
    const transfer = {
      setData: (type: string, value: string) => data.set(type, value),
      effectAllowed: 'all'
    } as unknown as DataTransfer;
    const ref = {
      connection: 'pg',
      catalog: 'shop',
      schema: 'public',
      table: 'orders'
    };
    setTableDrag(transfer, ref);
    expect(JSON.parse(data.get(TABLE_MIME)!)).toEqual(ref);
    expect(data.get('text/plain')).toBe('shop.public.orders');
    expect(transfer.effectAllowed).toBe('copy');
    expect(qualifiedName({ connection: 'lite', table: 't' })).toBe('t');
  });
});
