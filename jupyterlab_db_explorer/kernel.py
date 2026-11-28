"""Read a table or a query of DB Explorer into a DataFrame, from a kernel.

A notebook reaches the connections of the DB Explorer panel by their names::

    from jupyterlab_db_explorer.kernel import read_table

    orders = read_table("warehouse", "orders", schema="sales", limit=10_000, backend="pandas")

The connection comes from the same configuration that the Jupyter server
reads: the connections file (``~/.database/db_conf.json``), the ``DB_*``
environment variables and vault references. A password that the panel keeps
only in the server's memory is not in the kernel's process, so the kernel asks
for it once, with ``getpass``, and keeps it for the session.

``backend`` names the library of the frame. pandas and Polars read the rows
with their own readers. Any other library that narwhals supports, such as
"pyarrow", gets its frame from :func:`narwhals.from_dict`.

"Open as DataFrame" in the panel writes this code into a notebook cell. Other
extensions can write it too: :func:`table_sql` gives the statement that
:func:`read_table` runs.

This module imports neither the Jupyter server nor the handlers, so a kernel
needs only this package, SQLAlchemy, the database's driver and the library of
the frame.
"""

import functools
import getpass
import importlib

from . import engine, variables

__all__ = ["connect", "read_sql", "read_table", "table_sql"]

# The quotes of each dialect, as in the panel's preview (src/components/previewSql.ts).
_BACKTICK = {engine.DB_MYSQL, engine.DB_STARROCKS, engine.DB_HIVE_LDAP, engine.DB_HIVE_KERBEROS}


def _quote(name, dialect):
    if dialect in _BACKTICK:
        return "`" + name.replace("`", "``") + "`"
    if dialect == engine.DB_SQLSERVER:
        return "[" + name.replace("]", "]]") + "]"
    return '"' + name.replace('"', '""') + '"'


def table_sql(dialect, table, schema=None, catalog=None, limit=None):
    """The statement that reads a table, and the database to connect to.

    ``dialect`` is the connection's ``db_type``. Returns ``(sql, database)``.
    PostgreSQL cannot read another database's table from one connection, so a
    catalog there is the database to connect to; Trino, StarRocks and SQL
    Server put it in front of the schema.
    """
    dialect = str(dialect)
    database = None
    parts = []
    if catalog and dialect == engine.DB_PGSQL:
        database = catalog
    elif catalog:
        parts.append(catalog)
    if schema:
        parts.append(schema)
    parts.append(table)
    name = ".".join(_quote(part, dialect) for part in parts)
    if limit is None:
        return f"SELECT * FROM {name}", database
    limit = int(limit)
    if dialect == engine.DB_SQLSERVER:
        return f"SELECT TOP {limit} * FROM {name}", database
    if dialect == engine.DB_ORACLE:
        return f"SELECT * FROM {name} FETCH FIRST {limit} ROWS ONLY", database
    return f"SELECT * FROM {name} LIMIT {limit}", database


def _info(connection):
    info = engine.getDbInfo(connection)
    if info is None:
        raise LookupError(f"DB Explorer has no connection named {connection!r}")
    return info


def connect(connection, database=None):
    """An SQLAlchemy engine for a connection of the DB Explorer panel.

    ``database`` replaces the connection's default database, as the panel's
    SQL console does for a database picked in the tree.
    """
    _info(connection)
    eng = engine.getEngine(connection, database)
    if not eng:
        ready, user = engine.check_pass(connection)
        if not ready:
            who = f"{user}@{connection}" if user else connection
            ok, error = engine.set_pass(connection, user, getpass.getpass(f"Password for {who}: "))
            if not ok:
                raise PermissionError(f"{connection}: {error}")
            eng = engine.getEngine(connection, database)
    if not eng:
        raise ConnectionError(f"Could not open the connection {connection!r}")
    return eng


def _module(name, backend):
    try:
        return importlib.import_module(name)
    except ImportError as error:
        raise ImportError(f"backend={backend!r} needs {name} in the kernel's environment") from error


def _read_rows(nw, backend, sql, conn, **kwargs):
    # The SQL console runs a query this way too, so the query reads the same in both.
    result = conn.exec_driver_sql(sql)
    names = list(result.keys())
    twice = [name for name in names if names.count(name) > 1]
    if twice:
        raise ValueError(f"The query returns the column {twice[0]!r} more than once: give each column its own name")
    rows = result.fetchall()
    columns = {name: [row[i] for row in rows] for i, name in enumerate(names)}
    return nw.from_dict(columns, backend=backend, **kwargs).to_native()


def _read_polars(pl, sql, conn, **kwargs):
    # The driver's connection, so that Polars runs the query as the SQL console does; Polars 1
    # also needs greenlet for a SQLAlchemy one (https://github.com/pola-rs/polars/issues/29708).
    return pl.read_database(sql, conn.connection.dbapi_connection, **kwargs)


def _reader(backend):
    """The function that reads ``(sql, conn, **kwargs)`` into a frame of ``backend``."""
    if backend == "pandas":
        return _module("pandas", backend).read_sql_query
    if backend == "polars":
        return functools.partial(_read_polars, _module("polars", backend))
    return functools.partial(_read_rows, _module("narwhals", backend), backend)


def _read(connection, sql, database, backend, kwargs):
    read = _reader(backend)
    with connect(connection, database).connect() as conn:
        return read(sql, conn, **kwargs)


def read_sql(connection, sql, *, database=None, backend="pandas", **kwargs):
    """The result of a query on a connection of the DB Explorer panel, as a DataFrame.

    ``${name}`` in the query is replaced as the panel replaces it: by a
    variable of the Variables panel, or else by the environment variable.
    ``backend`` is the library of the frame. Other keyword arguments go to its
    reader: :func:`pandas.read_sql_query`, :func:`polars.read_database`, or
    :func:`narwhals.from_dict` for any other library.
    """
    return _read(connection, variables.resolve(sql), database, backend, kwargs)


def read_table(connection, table, *, schema=None, catalog=None, limit=None, database=None, backend="pandas", **kwargs):
    """A table of a connection of the DB Explorer panel, as a DataFrame.

    ``schema`` and ``catalog`` are the levels above the table in the panel's
    tree. ``limit`` caps the rows read, and ``None`` reads them all.
    ``backend`` and the other keyword arguments are as in :func:`read_sql`.
    """
    sql, catalog_database = table_sql(
        _info(connection)["db_type"], table, schema=schema, catalog=catalog, limit=limit
    )
    return _read(connection, sql, database or catalog_database, backend, kwargs)
