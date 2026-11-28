import os
import sqlite3
import subprocess
import sys
from pathlib import Path
from unittest.mock import patch

import pytest

from .. import engine, kernel


@pytest.fixture
def lite(tmp_path):
    """A SQLite connection named "lite", with a table of three orders."""
    path = tmp_path / "shop.db"
    with sqlite3.connect(path) as conn:
        conn.execute("create table orders (id int, amount real)")
        conn.executemany("insert into orders values (?, ?)", [(1, 5.0), (2, 12.5), (3, 30.0)])
    info = {"db_id": "lite", "db_type": engine.DB_SQLITE, "db_name": str(path)}
    with patch("jupyterlab_db_explorer.engine._getDbInfo", side_effect=lambda name: info if name == "lite" else None):
        # A variable of the user's own Variables panel must not leak in.
        with patch("jupyterlab_db_explorer.variables._read", return_value={}):
            yield path


@pytest.mark.parametrize(
    "dialect, table, schema, catalog, limit, expected",
    [
        (engine.DB_SQLITE, "orders", None, None, 10, ('SELECT * FROM "orders" LIMIT 10', None)),
        (engine.DB_MYSQL, "orders", "sales", None, None, ("SELECT * FROM `sales`.`orders`", None)),
        (engine.DB_SQLSERVER, "orders", "dbo", "shop", 5, ("SELECT TOP 5 * FROM [shop].[dbo].[orders]", None)),
        (engine.DB_ORACLE, "orders", "sales", None, 5, ('SELECT * FROM "sales"."orders" FETCH FIRST 5 ROWS ONLY', None)),
        # PostgreSQL connects to the catalog, since one connection cannot reach another database.
        (engine.DB_PGSQL, "orders", "public", "shop", None, ('SELECT * FROM "public"."orders"', "shop")),
        (engine.DB_TRINO, "orders", "sales", "hive", None, ('SELECT * FROM "hive"."sales"."orders"', None)),
        # A quote inside a name is doubled.
        (engine.DB_SQLITE, 'we"ird', None, None, None, ('SELECT * FROM "we""ird"', None)),
        (engine.DB_MYSQL, "a`b", None, None, None, ("SELECT * FROM `a``b`", None)),
        (engine.DB_SQLSERVER, "a]b", None, None, None, ("SELECT * FROM [a]]b]", None)),
    ],
)
def test_table_sql_quotes_the_names_and_limits_the_rows_of_each_dialect(dialect, table, schema, catalog, limit, expected):
    assert kernel.table_sql(dialect, table, schema=schema, catalog=catalog, limit=limit) == expected


def test_read_table_reads_the_rows_of_a_table(lite):
    frame = kernel.read_table("lite", "orders", limit=2)
    assert list(frame.columns) == ["id", "amount"]
    assert frame["id"].tolist() == [1, 2]


def test_read_sql_replaces_variables_as_the_panel_does(lite, monkeypatch):
    monkeypatch.setenv("MIN_AMOUNT", "10")
    frame = kernel.read_sql("lite", "SELECT id FROM orders WHERE amount > ${MIN_AMOUNT} ORDER BY id")
    assert frame["id"].tolist() == [2, 3]


def test_read_table_reads_into_a_polars_frame(lite):
    polars = pytest.importorskip("polars")
    frame = kernel.read_table("lite", "orders", limit=2, backend="polars")
    assert isinstance(frame, polars.DataFrame)
    assert frame["id"].to_list() == [1, 2]


def test_read_table_reads_into_a_pyarrow_table_through_narwhals(lite):
    pyarrow = pytest.importorskip("pyarrow")
    pytest.importorskip("narwhals")
    frame = kernel.read_table("lite", "orders", limit=2, backend="pyarrow")
    assert isinstance(frame, pyarrow.Table)
    assert frame.column("id").to_pylist() == [1, 2]


def test_a_query_without_rows_keeps_its_columns_through_narwhals(lite):
    pytest.importorskip("pyarrow")
    pytest.importorskip("narwhals")
    frame = kernel.read_sql("lite", "SELECT id, amount FROM orders WHERE amount > 100", backend="pyarrow")
    assert frame.column_names == ["id", "amount"]
    assert frame.num_rows == 0


def test_a_column_name_twice_in_a_query_raises_through_narwhals(lite):
    pytest.importorskip("pyarrow")
    pytest.importorskip("narwhals")
    with pytest.raises(ValueError, match="column 'id' more than once"):
        kernel.read_sql("lite", "SELECT id, id FROM orders", backend="pyarrow")


def test_a_missing_library_is_named(lite, monkeypatch):
    monkeypatch.setitem(sys.modules, "polars", None)
    with pytest.raises(ImportError, match="backend='polars' needs polars"):
        kernel.read_table("lite", "orders", backend="polars")


def test_an_unknown_connection_says_so(lite):
    with pytest.raises(LookupError, match="no connection named 'nope'"):
        kernel.read_table("nope", "orders")


def test_connect_asks_once_for_a_password_that_only_the_server_kept():
    with patch.object(engine, "getDbInfo", return_value={"db_type": engine.DB_PGSQL, "db_user": "alice"}), patch.object(
        engine, "getEngine", side_effect=[None, "the engine"]
    ), patch.object(engine, "check_pass", return_value=(False, "alice")), patch.object(
        engine, "set_pass", return_value=(True, None)
    ) as set_pass, patch("jupyterlab_db_explorer.kernel.getpass.getpass", return_value="secret") as ask:
        assert kernel.connect("pg") == "the engine"
    ask.assert_called_once_with("Password for alice@pg: ")
    set_pass.assert_called_once_with("pg", "alice", "secret")


def test_a_wrong_password_raises():
    with patch.object(engine, "getDbInfo", return_value={"db_type": engine.DB_PGSQL}), patch.object(
        engine, "getEngine", return_value=None
    ), patch.object(engine, "check_pass", return_value=(False, "")), patch.object(
        engine, "set_pass", return_value=(False, "user or passwd error")
    ), patch("jupyterlab_db_explorer.kernel.getpass.getpass", return_value="wrong"):
        with pytest.raises(PermissionError, match="user or passwd error"):
            kernel.connect("pg")


def test_the_kernel_module_leaves_the_jupyter_server_out():
    root = Path(__file__).resolve().parents[2]
    code = (
        "import sys, jupyterlab_db_explorer.kernel;"
        "print('jupyter_server' in sys.modules, 'jupyterlab_db_explorer.handlers' in sys.modules)"
    )
    env = {**os.environ, "PYTHONPATH": os.pathsep.join([str(root), os.environ.get("PYTHONPATH", "")])}
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, env=env, check=True)
    assert out.stdout.split() == ["False", "False"]


def test_the_server_extension_still_finds_its_handlers():
    from jupyterlab_db_explorer import setup_handlers

    assert callable(setup_handlers)
