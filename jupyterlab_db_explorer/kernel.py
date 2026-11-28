"""Read a table or a query of DB Explorer into pandas, from a kernel.

A notebook reaches the connections of the DB Explorer panel by their names::

    from jupyterlab_db_explorer.kernel import read_table

    orders = read_table("warehouse", "orders", schema="sales", limit=10_000)

The connection comes from the same configuration that the Jupyter server
reads: the connections file (``~/.database/db_conf.json``), the ``DB_*``
environment variables and vault references. A password that the panel keeps
only in the server's memory is not in the kernel's process, so the kernel asks
for it once, with ``getpass``, and keeps it for the session.

"Open as DataFrame" in the panel writes this code into a notebook cell. Other
extensions can write it too: :func:`table_sql` gives the statement that
:func:`read_table` runs.

This module imports neither the Jupyter server nor the handlers, so a kernel
needs only this package, SQLAlchemy, the database's driver and pandas.
"""

import getpass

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


def _read(connection, sql, database, params, kwargs):
    try:
        import pandas as pd
    except ImportError as error:
        raise ImportError("Reading into a DataFrame needs pandas in the kernel's environment") from error
    with connect(connection, database).connect() as conn:
        return pd.read_sql_query(sql, conn, params=params, **kwargs)


def read_sql(connection, sql, *, database=None, params=None, **kwargs):
    """The result of a query on a connection of the DB Explorer panel, as a DataFrame.

    ``${name}`` in the query is replaced as the panel replaces it: by a
    variable of the Variables panel, or else by the environment variable.
    Other keyword arguments go to :func:`pandas.read_sql_query`.
    """
    return _read(connection, variables.resolve(sql), database, params, kwargs)


def read_table(connection, table, *, schema=None, catalog=None, limit=None, database=None, **kwargs):
    """A table of a connection of the DB Explorer panel, as a DataFrame.

    ``schema`` and ``catalog`` are the levels above the table in the panel's
    tree. ``limit`` caps the rows read, and ``None`` reads them all. Other
    keyword arguments go to :func:`pandas.read_sql_query`.
    """
    sql, catalog_database = table_sql(
        _info(connection)["db_type"], table, schema=schema, catalog=catalog, limit=limit
    )
    return _read(connection, sql, database or catalog_database, None, kwargs)
