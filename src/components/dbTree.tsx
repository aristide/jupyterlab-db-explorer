import * as React from 'react';
import { Signal } from '@lumino/signaling';
import { Menu } from '@lumino/widgets';
import { CommandRegistry } from '@lumino/commands';
import { Clipboard, showDialog, Dialog } from '@jupyterlab/apputils';
import { copyIcon, clearIcon } from '@jupyterlab/ui-components';

import { SqlModel, QueryModel, getSqlModel } from '../model';
import { IDbItem, ConnType } from '../interfaces';
import { IJpServices } from '../JpServices';
import { queryIcon, deleteIcon } from '../icons';
import { newSqlConsole } from '../sqlConsole';
import { CommandIDs } from '../cmd_menu';
import { ITableRef, setTableDrag } from '../dataframe';
import { tablePreviewSql } from './previewSql';
import { buildVisibleRows, TreeRow, pathKey } from './treeModel';

// Brand-logo SVGs used as masked glyphs on the colored connection swatch.
import postgresSvg from '../../style/db-icons/postgresql.svg';
import mysqlBrandSvg from '../../style/db-icons/mysql.svg';
import sqliteBrandSvg from '../../style/db-icons/sqlite.svg';
import oracleBrandSvg from '../../style/db-icons/oracle.svg';
import hiveBrandSvg from '../../style/db-icons/apachehive.svg';
import trinoBrandSvg from '../../style/db-icons/trino.svg';
import starrocksBrandSvg from '../../style/db-icons/starrocks.svg';
import sqlserverBrandSvg from '../../style/db-icons/microsoftsqlserver.svg';

export interface IDbTreeProps {
  model: SqlModel;
  jp_services: IJpServices;
  /** Called when the user clicks the "Add new connection" toolbar button. */
  onAddConn: () => void;
}

interface IDbTreeState {
  filter: string;
  expanded: Set<string>;
  loading: Set<string>;
  errorKeys: Set<string>;
  selectedKey?: string;
  selectedPath: IDbItem[];
  refreshing: boolean;
  /** Bumped on every external model mutation so the render re-pulls the
   *  latest state. The model mutates IDbItem.next in place which React can't
   *  observe directly. */
  tick: number;
}

// ─── DB type catalog (brand swatches mirror ConnectionForm + design) ──────
type DbCatalogEntry = { swatch: string; mono: string; brandSvg: string };
const DB_CATALOG: Record<number, DbCatalogEntry> = {
  [ConnType.DB_MYSQL]: {
    swatch: '#E48E00',
    mono: 'MY',
    brandSvg: mysqlBrandSvg
  },
  [ConnType.DB_PGSQL]: { swatch: '#336791', mono: 'PG', brandSvg: postgresSvg },
  [ConnType.DB_ORACLE]: {
    swatch: '#C74634',
    mono: 'OR',
    brandSvg: oracleBrandSvg
  },
  [ConnType.DB_HIVE_LDAP]: {
    swatch: '#FDB813',
    mono: 'HV',
    brandSvg: hiveBrandSvg
  },
  [ConnType.DB_HIVE_KERBEROS]: {
    swatch: '#FDB813',
    mono: 'HV',
    brandSvg: hiveBrandSvg
  },
  [ConnType.DB_SQLITE]: {
    swatch: '#003B57',
    mono: 'SQ',
    brandSvg: sqliteBrandSvg
  },
  [ConnType.DB_TRINO]: {
    swatch: '#DD00A1',
    mono: 'TR',
    brandSvg: trinoBrandSvg
  },
  [ConnType.DB_STARROCKS]: {
    swatch: '#1FA0A0',
    mono: 'SR',
    brandSvg: starrocksBrandSvg
  },
  [ConnType.DB_SQLSERVER]: {
    swatch: '#A91D22',
    mono: 'MS',
    brandSvg: sqlserverBrandSvg
  }
};

const DB_LABEL: Record<number, string> = {
  [ConnType.DB_MYSQL]: 'MySQL',
  [ConnType.DB_PGSQL]: 'PostgreSQL',
  [ConnType.DB_ORACLE]: 'Oracle',
  [ConnType.DB_HIVE_LDAP]: 'Hive (LDAP)',
  [ConnType.DB_HIVE_KERBEROS]: 'Hive (Kerberos)',
  [ConnType.DB_SQLITE]: 'SQLite',
  [ConnType.DB_TRINO]: 'Trino',
  [ConnType.DB_STARROCKS]: 'StarRocks',
  [ConnType.DB_SQLSERVER]: 'SQL Server'
};

function svgToDataUrl(svg: string): string {
  return `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}")`;
}

// Pre-compute brand-SVG data URLs once at module load.
const DB_GLYPH_URL: Record<number, string> = (() => {
  const out: Record<number, string> = {};
  for (const k of Object.keys(DB_CATALOG)) {
    const code = Number(k);
    out[code] = svgToDataUrl(DB_CATALOG[code].brandSvg);
  }
  return out;
})();

// ─── Inline SVG glyphs (ported from the design's <Icon name=…/>) ──────────
type GlyphName =
  | 'chev'
  | 'search'
  | 'close'
  | 'refresh'
  | 'add-conn'
  | 'folder'
  | 'schema'
  | 'table'
  | 'view'
  | 'column'
  | 'spinner'
  | 'warning'
  | 'dots'
  | 'eye'
  | 'copy';

function Glyph({
  name,
  size = 16
}: {
  name: GlyphName;
  size?: number;
}): React.ReactElement {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 20 20',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true
  };
  switch (name) {
    case 'chev':
      // Thin outline chevron matching DBeaver's navigator tree twisty (a
      // simple ">" / "⌄" arrow, not a solid triangle). Points down
      // (drilled in / expanded) by default; the .is-collapsed CSS rotation
      // (-90deg) turns it to point right (collapsed).
      return (
        <svg {...common} strokeWidth={2.2}>
          <path d="M5 7L10 13L15 7" />
        </svg>
      );
    case 'search':
      return (
        <svg {...common}>
          <circle cx="9" cy="9" r="5.2" />
          <path d="M13 13l3.5 3.5" />
        </svg>
      );
    case 'close':
      return (
        <svg {...common}>
          <path d="M5 5l10 10M15 5L5 15" />
        </svg>
      );
    case 'refresh':
      return (
        <svg {...common}>
          <path d="M3 10a7 7 0 0112-4.9L17 8" />
          <path d="M17 3v5h-5" />
        </svg>
      );
    case 'add-conn':
      return (
        <svg {...common}>
          <ellipse cx="8" cy="5" rx="4.5" ry="1.6" />
          <path d="M3.5 5v8c0 .9 2 1.6 4.5 1.6" />
          <path d="M3.5 9c0 .9 2 1.6 4.5 1.6" />
          <circle cx="14.5" cy="13.5" r="3.5" />
          <path d="M14.5 12v3M13 13.5h3" />
        </svg>
      );
    case 'folder':
      return (
        <svg {...common}>
          <path d="M3 6.5C3 5.7 3.7 5 4.5 5h3l1.5 1.5h6.5c.8 0 1.5.7 1.5 1.5v6.5c0 .8-.7 1.5-1.5 1.5h-11C3.7 16 3 15.3 3 14.5v-8z" />
        </svg>
      );
    case 'schema':
      return (
        <svg {...common}>
          <ellipse cx="10" cy="5" rx="5.5" ry="2" />
          <path d="M4.5 5v10c0 1.1 2.46 2 5.5 2s5.5-.9 5.5-2V5" />
          <path d="M4.5 10c0 1.1 2.46 2 5.5 2s5.5-.9 5.5-2" />
        </svg>
      );
    case 'table':
      return (
        <svg {...common}>
          <rect x="3.5" y="4.5" width="13" height="11" rx="1.2" />
          <path d="M3.5 8.5h13M3.5 12h13M8 4.5v11M13 4.5v11" />
        </svg>
      );
    case 'view':
      return (
        <svg {...common}>
          <rect x="3.5" y="4.5" width="13" height="11" rx="1.2" />
          <path d="M6 8h8M6 11h8M6 14h5" />
        </svg>
      );
    case 'column':
      return (
        <svg {...common}>
          <path d="M5 4v12M10 4v12M15 4v12" />
        </svg>
      );
    case 'spinner':
      return (
        <svg {...common}>
          <path d="M10 2a8 8 0 018 8" strokeWidth={2} />
        </svg>
      );
    case 'warning':
      return (
        <svg {...common}>
          <path d="M10 3l8 14H2l8-14z" />
          <path d="M10 8v4M10 14.5v.5" />
        </svg>
      );
    case 'dots':
      return (
        <svg {...common}>
          <circle cx="5" cy="10" r="1.4" fill="currentColor" stroke="none" />
          <circle cx="10" cy="10" r="1.4" fill="currentColor" stroke="none" />
          <circle cx="15" cy="10" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'eye':
      return (
        <svg {...common}>
          <path d="M1.8 10s2.9-5.5 8.2-5.5S18.2 10 18.2 10 15.3 15.5 10 15.5 1.8 10 1.8 10z" />
          <circle cx="10" cy="10" r="2.4" />
        </svg>
      );
    case 'copy':
      return (
        <svg {...common}>
          <rect x="6" y="6" width="10" height="10" rx="1.2" />
          <path d="M4 12V5.5C4 4.7 4.7 4 5.5 4H12" />
        </svg>
      );
    default:
      return <svg {...common} />;
  }
}

// ─── Filter-match highlighting in labels ───────────────────────────────────
function Highlight({
  text,
  query
}: {
  text: string;
  query: string;
}): React.ReactElement {
  if (!query) {
    return <>{text}</>;
  }
  const q = query.trim();
  if (!q) {
    return <>{text}</>;
  }
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx === -1) {
    return <>{text}</>;
  }
  return (
    <>
      {text.slice(0, idx)}
      <span className="d4n-tv__hit">{text.slice(idx, idx + q.length)}</span>
      {text.slice(idx + q.length)}
    </>
  );
}

export class DbTree extends React.Component<IDbTreeProps, IDbTreeState> {
  constructor(props: IDbTreeProps) {
    super(props);
    this.state = {
      filter: '',
      expanded: new Set(),
      loading: new Set(),
      errorKeys: new Set(),
      selectedPath: [],
      refreshing: false,
      tick: 0
    };
  }

  async componentDidMount(): Promise<void> {
    const { model } = this.props;
    model.passwd_settled.connect(this._onPasswdSettled, this);
    model.conn_changed.connect(this._onConnChanged, this);

    await model.init();
    await this._safeLoad([]);
    this._bump();
  }

  componentWillUnmount(): void {
    Signal.clearData(this);
  }

  render(): React.ReactElement {
    const { model, jp_services } = this.props;
    const { trans } = jp_services;
    const { filter, expanded, loading, errorKeys, selectedKey, refreshing } =
      this.state;
    const rows = buildVisibleRows(
      model,
      this._effectiveExpanded(expanded, filter),
      loading,
      errorKeys,
      filter.toLowerCase()
    );
    const connCount = model.get_list([]).length;
    const matchCount = filter ? this._countMatches(rows, filter) : 0;

    return (
      <section className="d4n-tv d4n-tv--refined d4n-tv--comfortable-density d4n-tv--guides">
        <header className="d4n-tv__header">
          <div className="d4n-tv__header-row">
            <div className="d4n-tv__icon">
              <Glyph name="schema" size={18} />
            </div>
            <div className="d4n-tv__titles">
              <h2 className="d4n-tv__title">{trans.__('Databases')}</h2>
              <p className="d4n-tv__subtitle">
                <span
                  className={`d4n-tv__pulse ${refreshing ? 'is-loading' : ''}`}
                  aria-hidden="true"
                />
                {refreshing
                  ? trans.__('Refreshing…')
                  : `${connCount} ${connCount === 1 ? trans.__('connection') : trans.__('connections')}`}
              </p>
            </div>
          </div>
        </header>

        <div className="d4n-tv__toolbar">
          <div className="d4n-tv__filter">
            <span className="d4n-tv__filter-icon">
              <Glyph name="search" size={14} />
            </span>
            <input
              type="text"
              placeholder={trans.__('filter by name')}
              value={filter}
              onChange={this._setFilter}
              aria-label={trans.__('Filter tree')}
            />
            {filter && (
              <>
                <span className="d4n-tv__filter-count">{matchCount}</span>
                <button
                  type="button"
                  className="d4n-tv__filter-clear"
                  aria-label={trans.__('Clear filter')}
                  onClick={this._clearFilter}
                >
                  <Glyph name="close" size={12} />
                </button>
              </>
            )}
          </div>
          <span className="d4n-tv__actions">
            <button
              type="button"
              className="d4n-tv-iconbtn"
              aria-label={trans.__('Add new connection')}
              title={trans.__('Add new connection')}
              onClick={this.props.onAddConn}
            >
              <Glyph name="add-conn" size={16} />
            </button>
            <button
              type="button"
              className={`d4n-tv-iconbtn ${refreshing ? 'is-spinning' : ''}`}
              aria-label={trans.__('Refresh')}
              title={trans.__('Refresh')}
              onClick={() => this.refreshSelected()}
            >
              <Glyph name="refresh" size={14} />
            </button>
          </span>
        </div>

        <div
          className="d4n-tv__scroll"
          role="tree"
          aria-label={trans.__('Database connections')}
        >
          {rows.length === 0 ? (
            <div className="d4n-tv__empty">
              <strong>
                {filter ? trans.__('No matches') : trans.__('No connections')}
              </strong>
              {filter
                ? trans.__('Nothing in this tree matches "%1".', filter)
                : trans.__(
                    'Use the + button above to add a database connection.'
                  )}
            </div>
          ) : (
            rows.map(row => this._renderRow(row, selectedKey, filter))
          )}
        </div>

        {this._renderFooter()}
      </section>
    );
  }

  private _renderFooter(): React.ReactElement {
    const { trans } = this.props.jp_services;
    const { selectedPath } = this.state;
    const breadcrumb =
      selectedPath.length > 0
        ? selectedPath.map(p => p.name).join('  ›  ')
        : trans.__('No selection');
    const counts =
      selectedPath.length > 0 ? this._countDescendants(selectedPath[0]) : null;
    const metaText = counts
      ? `${counts.schemas} ${trans.__('schemas')} · ${counts.tables} ${trans.__('tables')}${counts.views ? ` · ${counts.views} ${trans.__('views')}` : ''}`
      : '';
    return (
      <footer className="d4n-tv__footer">
        <span className="d4n-tv__footer-dot" aria-hidden="true" />
        <span
          className="d4n-tv__footer-path"
          title={selectedPath.map(p => p.name).join(' / ')}
        >
          {breadcrumb}
        </span>
        {metaText && (
          <>
            <span className="d4n-tv__footer-sep" aria-hidden="true" />
            <span className="d4n-tv__footer-meta">{metaText}</span>
          </>
        )}
      </footer>
    );
  }

  /** Walk the raw model tree under a connection and tally schemas / tables /
   *  views for the footer status line. Uses the same internal _item_list
   *  access pattern as treeModel.ts. */
  private _countDescendants(connItem: IDbItem): {
    schemas: number;
    tables: number;
    views: number;
  } {
    const root = (this.props.model as unknown as { _item_list: IDbItem[] })
      ._item_list;
    let schemas = 0;
    let tables = 0;
    let views = 0;
    const walk = (item: IDbItem): void => {
      if (item.type === 'db') {
        schemas++;
      }
      if (item.type === 'table') {
        if (item.subtype === 'V') {
          views++;
        } else {
          tables++;
        }
      }
      const next = item.next;
      if (Array.isArray(next)) {
        for (const c of next) {
          walk(c);
        }
      }
    };
    const conn = root.find(
      c => c.name === connItem.name && c.type === connItem.type
    );
    if (conn && Array.isArray(conn.next)) {
      for (const c of conn.next) {
        walk(c);
      }
    }
    return { schemas, tables, views };
  }

  /** Public — called by SqlPanel's Refresh toolbar button if it holds a ref.
   *  Also bound to our own internal Refresh button. */
  refreshSelected = async (): Promise<void> => {
    const { model } = this.props;
    const { selectedPath } = this.state;
    this.setState({ refreshing: true });
    try {
      if (selectedPath.length === 0) {
        model.refresh([]);
        this.setState({ expanded: new Set(), errorKeys: new Set() });
        await this._safeLoad([]);
      } else {
        model.refresh(selectedPath);
        const key = pathKey(selectedPath);
        const errorKeys = new Set(this.state.errorKeys);
        errorKeys.delete(key);
        this.setState({ errorKeys });
        await this._safeLoad(selectedPath);
      }
    } finally {
      this.setState({ refreshing: false });
      this._bump();
    }
  };

  private _effectiveExpanded(
    expanded: Set<string>,
    filter: string
  ): Set<string> {
    // When filtering, force-open all loaded nodes so matches surface without
    // requiring manual expansion. buildVisibleRows still drives visibility
    // off node-matching logic, so non-matching subtrees stay hidden.
    if (!filter) {
      return expanded;
    }
    return expanded;
  }

  private _countMatches(rows: TreeRow[], filter: string): number {
    const q = filter.toLowerCase();
    let n = 0;
    for (const r of rows) {
      if (
        r.kind === 'real' &&
        r.item &&
        (r.item.name.toLowerCase().includes(q) ||
          (r.item.desc && r.item.desc.toLowerCase().includes(q)))
      ) {
        n++;
      }
    }
    return n;
  }

  private _setFilter = (ev: React.ChangeEvent<HTMLInputElement>): void => {
    this.setState({ filter: ev.target.value });
  };

  private _clearFilter = (): void => {
    this.setState({ filter: '' });
  };

  private _renderRow(
    row: TreeRow,
    selectedKey: string | undefined,
    filter: string
  ): React.ReactElement {
    const isSelected = selectedKey === row.pathKey;
    const classBase = `d4n-tv__row is-${this._rowTypeClass(row)}`;
    const cls = `${classBase}${isSelected ? ' is-selected' : ''}`;
    const isLeaf = !row.hasChildren;
    // A table row drags its reference, for a notebook cell, a SQL console or
    // another extension (TABLE_MIME in ../dataframe.ts).
    const table = this._tableRef(row);
    return (
      <div
        key={row.pathKey}
        className={cls}
        role="treeitem"
        aria-expanded={isLeaf ? undefined : row.isOpen}
        aria-selected={isSelected}
        onClick={this._onRowClick(row)}
        onContextMenu={this._onRowContextMenu(row)}
        title={this._rowTitle(row)}
        draggable={table !== null}
        onDragStart={table ? this._onRowDragStart(table) : undefined}
      >
        <span className="d4n-tv__indent" aria-hidden="true">
          {Array.from({ length: row.depth }).map((_, i) => (
            <span className="d4n-tv__rail" key={i} />
          ))}
        </span>

        <button
          type="button"
          className={`d4n-tv__twisty${!row.isOpen ? ' is-collapsed' : ''}${isLeaf ? ' is-leaf' : ''}`}
          onClick={this._onTwistyClick(row)}
          aria-label={isLeaf ? '' : row.isOpen ? 'Collapse' : 'Expand'}
          tabIndex={-1}
        >
          <Glyph name="chev" size={18} />
        </button>

        {this._renderGlyph(row)}

        <span className="d4n-tv__label">
          {row.kind === 'group' || row.kind === 'empty' ? (
            row.label || ''
          ) : row.item ? (
            <Highlight text={row.item.name} query={filter} />
          ) : (
            ''
          )}
        </span>

        {row.kind === 'group' && typeof row.count === 'number' && (
          <span className="d4n-tv__count">{row.count}</span>
        )}

        {row.kind === 'real' && row.item?.type === 'conn' && row.item.desc && (
          <span className="d4n-tv__sublabel">{row.item.desc}</span>
        )}

        {row.kind === 'real' && row.item?.type === 'col' && row.item.desc && (
          <span className="d4n-tv__col-type">{row.item.desc}</span>
        )}

        {this._renderHoverActions(row)}

        {row.isLoading && (
          <span
            className="d4n-tv__nicon"
            style={{ marginLeft: 'auto', width: 14, height: 14 }}
          >
            <Glyph name="spinner" size={12} />
          </span>
        )}
        {row.isError && !row.isLoading && (
          <span
            className="d4n-tv__nicon"
            style={{ marginLeft: 'auto', color: 'var(--tv-danger)' }}
            title="Load failed — right-click to retry"
          >
            <Glyph name="warning" size={12} />
          </span>
        )}
      </div>
    );
  }

  private _renderHoverActions(row: TreeRow): React.ReactElement | null {
    if (row.kind !== 'real' || !row.item) {
      return null;
    }
    const { trans } = this.props.jp_services;
    const item = row.item;
    if (item.type === 'conn') {
      return (
        <span className="d4n-tv__hover">
          <button
            type="button"
            className="d4n-tv-mini"
            aria-label={trans.__('Refresh connection')}
            title={trans.__('Refresh connection')}
            onClick={this._onHoverRefreshConn(row)}
          >
            <Glyph name="refresh" size={12} />
          </button>
          <button
            type="button"
            className="d4n-tv-mini"
            aria-label={trans.__('More')}
            title={trans.__('More')}
            onClick={this._onHoverMore(row)}
          >
            <Glyph name="dots" size={14} />
          </button>
        </span>
      );
    }
    if (item.type === 'table') {
      return (
        <span className="d4n-tv__hover">
          <button
            type="button"
            className="d4n-tv-mini"
            aria-label={trans.__('Preview rows')}
            title={trans.__('Preview rows')}
            onClick={this._onHoverPreview(row)}
          >
            <Glyph name="eye" size={12} />
          </button>
          <button
            type="button"
            className="d4n-tv-mini"
            aria-label={trans.__('Copy name')}
            title={trans.__('Copy name')}
            onClick={this._onHoverCopyTable(row)}
          >
            <Glyph name="copy" size={12} />
          </button>
          <button
            type="button"
            className="d4n-tv-mini"
            aria-label={trans.__('Open as DataFrame')}
            title={trans.__('Open as DataFrame')}
            onClick={this._onHoverDataFrame(row)}
          >
            <Glyph name="table" size={12} />
          </button>
        </span>
      );
    }
    if (item.type === 'db' || item.type === 'catalog') {
      return (
        <span className="d4n-tv__hover">
          <button
            type="button"
            className="d4n-tv-mini"
            aria-label={trans.__('Copy name')}
            title={trans.__('Copy name')}
            onClick={this._onHoverCopyName(row)}
          >
            <Glyph name="copy" size={12} />
          </button>
        </span>
      );
    }
    return null;
  }

  private _onHoverRefreshConn =
    (row: TreeRow) =>
    async (ev: React.MouseEvent<HTMLButtonElement, MouseEvent>) => {
      ev.stopPropagation();
      if (!row.item) {
        return;
      }
      const conn = row.item;
      this.props.model.refresh([conn]);
      const key = pathKey([conn]);
      const errorKeys = new Set(this.state.errorKeys);
      errorKeys.delete(key);
      this.setState({ errorKeys });
      await this._safeLoad([conn]);
      this._bump();
    };

  private _onHoverMore =
    (row: TreeRow) => (ev: React.MouseEvent<HTMLButtonElement, MouseEvent>) => {
      ev.stopPropagation();
      const menu = this._buildMenu(row);
      if (!menu) {
        return;
      }
      const rect = ev.currentTarget.getBoundingClientRect();
      menu.open(rect.left, rect.bottom);
    };

  private _onHoverPreview =
    (row: TreeRow) => (ev: React.MouseEvent<HTMLButtonElement, MouseEvent>) => {
      ev.stopPropagation();
      if (!row.item) {
        return;
      }
      const dbid = row.ancestors[0]?.name || '';
      const schema = row.ancestors.find(a => a.type === 'db')?.name || '';
      const catalog = row.ancestors.find(a => a.type === 'catalog')?.name;
      this._openConsoleForTable(dbid, schema, row.item.name, catalog);
    };

  private _onHoverCopyTable =
    (row: TreeRow) => (ev: React.MouseEvent<HTMLButtonElement, MouseEvent>) => {
      ev.stopPropagation();
      if (!row.item) {
        return;
      }
      const schema = row.ancestors.find(a => a.type === 'db')?.name;
      const catalog = row.ancestors.find(a => a.type === 'catalog')?.name;
      const fq = [catalog, schema, row.item.name].filter(Boolean).join('.');
      Clipboard.copyToSystem(fq);
    };

  private _onHoverDataFrame =
    (row: TreeRow) => (ev: React.MouseEvent<HTMLButtonElement, MouseEvent>) => {
      ev.stopPropagation();
      this._openAsDataFrame(row);
    };

  /** The table that a row stands for, or null for any other row. */
  private _tableRef(row: TreeRow): ITableRef | null {
    if (row.kind !== 'real' || row.item?.type !== 'table') {
      return null;
    }
    const connection = row.ancestors[0]?.name || '';
    const conn = getSqlModel()
      .get_list([])
      .find(c => c.name === connection);
    return {
      connection,
      catalog: row.ancestors.find(a => a.type === 'catalog')?.name,
      schema: row.ancestors.find(a => a.type === 'db')?.name,
      table: row.item.name,
      dialect: conn?.subtype
    };
  }

  private _onRowDragStart =
    (table: ITableRef) => (ev: React.DragEvent<HTMLDivElement>) => {
      setTableDrag(ev.dataTransfer, table);
    };

  private _openAsDataFrame(row: TreeRow): void {
    const table = this._tableRef(row);
    if (table) {
      // JSON drops the levels a connection does not have.
      void this.props.jp_services.app.commands.execute(
        CommandIDs.openAsDataFrame,
        JSON.parse(JSON.stringify(table))
      );
    }
  }

  private _onHoverCopyName =
    (row: TreeRow) => (ev: React.MouseEvent<HTMLButtonElement, MouseEvent>) => {
      ev.stopPropagation();
      if (!row.item) {
        return;
      }
      Clipboard.copyToSystem(row.item.name);
    };

  private _rowTypeClass(row: TreeRow): string {
    if (row.kind === 'group') {
      return 'folder';
    }
    if (row.kind === 'empty') {
      return 'folder';
    }
    if (row.kind === 'error') {
      return 'folder';
    }
    if (!row.item) {
      return 'folder';
    }
    switch (row.item.type) {
      case 'conn':
        return 'conn';
      case 'catalog':
        return 'catalog';
      case 'db':
        return 'schema';
      case 'table':
        return row.item.subtype === 'V' ? 'view' : 'table';
      case 'col':
        return 'column';
      default:
        return 'folder';
    }
  }

  private _renderGlyph(row: TreeRow): React.ReactElement {
    if (row.kind === 'group' || row.kind === 'empty') {
      return (
        <span className="d4n-tv__nicon d4n-tv__nicon--folder">
          <Glyph name="folder" size={14} />
        </span>
      );
    }
    if (!row.item) {
      return <span className="d4n-tv__nicon" />;
    }
    const item = row.item;
    if (item.type === 'conn') {
      const subtype = (item.subtype as ConnType) || ConnType.DB_MYSQL;
      const cat = DB_CATALOG[subtype];
      const glyphUrl = DB_GLYPH_URL[subtype];
      return (
        <span
          className="d4n-tv__nicon d4n-tv__nicon--conn"
          style={{ background: cat?.swatch || 'var(--d4n-slate)' }}
        >
          {glyphUrl ? (
            <span
              className="d4n-tv__conn-glyph"
              style={{ ['--db-icon' as string]: glyphUrl }}
            />
          ) : (
            <span className="d4n-tv__conn-mono">{cat?.mono || '??'}</span>
          )}
        </span>
      );
    }
    if (item.type === 'catalog') {
      return (
        <span className="d4n-tv__nicon d4n-tv__nicon--catalog">
          <Glyph name="folder" size={15} />
        </span>
      );
    }
    if (item.type === 'db') {
      return (
        <span className="d4n-tv__nicon d4n-tv__nicon--schema">
          <Glyph name="schema" size={15} />
        </span>
      );
    }
    if (item.type === 'table') {
      if (item.subtype === 'V') {
        return (
          <span className="d4n-tv__nicon d4n-tv__nicon--view">
            <Glyph name="view" size={14} />
          </span>
        );
      }
      return (
        <span className="d4n-tv__nicon d4n-tv__nicon--table">
          <Glyph name="table" size={14} />
        </span>
      );
    }
    if (item.type === 'col') {
      return (
        <span className="d4n-tv__nicon d4n-tv__nicon--column">
          <Glyph name="column" size={12} />
        </span>
      );
    }
    return <span className="d4n-tv__nicon" />;
  }

  private _rowTitle(row: TreeRow): string {
    if (row.kind === 'group' || row.kind === 'empty') {
      return row.label || '';
    }
    if (!row.item) {
      return '';
    }
    const t = row.item.name + (row.item.desc ? '\n' + row.item.desc : '');
    return row.isError ? t + '\n(load failed — right-click to retry)' : t;
  }

  private _onTwistyClick =
    (row: TreeRow) => (ev: React.MouseEvent<HTMLButtonElement, MouseEvent>) => {
      ev.stopPropagation();
      if (!row.hasChildren) {
        return;
      }
      this._toggleRow(row);
    };

  private _onRowClick =
    (row: TreeRow) =>
    async (_ev: React.MouseEvent<HTMLDivElement, MouseEvent>) => {
      const selectedPath = row.item
        ? row.ancestors.concat(row.item)
        : row.ancestors;
      this.setState({ selectedKey: row.pathKey, selectedPath });
      if (row.hasChildren) {
        await this._toggleRow(row);
      }
    };

  private async _toggleRow(row: TreeRow): Promise<void> {
    const expanded = new Set(this.state.expanded);
    if (row.isOpen) {
      expanded.delete(row.pathKey);
      this.setState({ expanded });
      return;
    }
    expanded.add(row.pathKey);
    this.setState({ expanded });
    if (row.kind === 'real' && !row.isLoaded && row.item) {
      const path = row.ancestors.concat(row.item);
      await this._safeLoad(path);
      this._bump();
    }
  }

  private async _safeLoad(path: IDbItem[]): Promise<boolean> {
    const key = pathKey(path);
    const loading = new Set(this.state.loading);
    loading.add(key);
    this.setState({ loading });
    let ok = false;
    try {
      ok = await this.props.model.load_path(path);
    } finally {
      const next = new Set(this.state.loading);
      next.delete(key);
      const errorKeys = new Set(this.state.errorKeys);
      if (ok) {
        errorKeys.delete(key);
      } else if (path.length > 0) {
        errorKeys.add(key);
      }
      this.setState({ loading: next, errorKeys });
    }
    return ok;
  }

  private _bump(): void {
    this.setState({ tick: this.state.tick + 1 });
  }

  private _onConnChanged = (): void => {
    this.setState({ selectedKey: undefined, selectedPath: [] });
    this._bump();
  };

  private _onPasswdSettled = async (
    _sender: SqlModel,
    dbid: string
  ): Promise<void> => {
    const errorKeys = new Set(this.state.errorKeys);
    for (const k of Array.from(errorKeys)) {
      if (k.startsWith(`conn:${dbid}`)) {
        errorKeys.delete(k);
      }
    }
    this.setState({ errorKeys });

    const root = this.props.model.get_list([]);
    const conn = root.find(c => c.name === dbid);
    if (!conn) {
      return;
    }
    this.props.model.refresh([conn]);
    await this._safeLoad([conn]);
    this._bump();
  };

  private _onRowContextMenu =
    (row: TreeRow) => (ev: React.MouseEvent<HTMLDivElement, MouseEvent>) => {
      ev.preventDefault();
      if (row.kind !== 'real' || !row.item) {
        return;
      }
      const selectedPath = row.ancestors.concat(row.item);
      this.setState({ selectedKey: row.pathKey, selectedPath });
      const menu = this._buildMenu(row);
      if (!menu) {
        return;
      }
      menu.open(ev.clientX, ev.clientY);
    };

  private _buildMenu(row: TreeRow): Menu | null {
    if (!row.item) {
      return null;
    }
    const { trans } = this.props.jp_services;
    const item = row.item;
    const ancestors = row.ancestors;
    const commands = new CommandRegistry();
    const menu = new Menu({ commands });

    if (item.type === 'conn') {
      commands.addCommand('open-console', {
        label: trans.__('Open Sql Console'),
        icon: queryIcon.bindprops({ stylesheet: 'menuItem' }),
        execute: () => this._openConsole(item.name, '')
      });
      commands.addCommand('del-conn', {
        label: trans.__('Del Connection'),
        icon: deleteIcon.bindprops({ stylesheet: 'menuItem' }),
        execute: () => this._delConn(item.name)
      });
      commands.addCommand('clear-pass', {
        label: trans.__('Clear Passwd'),
        icon: clearIcon.bindprops({ stylesheet: 'menuItem' }),
        execute: () => getSqlModel().clear_pass(item.name)
      });
      menu.addItem({ command: 'open-console' });
      menu.addItem({ command: 'del-conn' });
      menu.addItem({ command: 'clear-pass' });
      return menu;
    }

    if (item.type === 'catalog' || item.type === 'db') {
      const dbid = ancestors[0]?.name || '';
      commands.addCommand('open-console', {
        label: trans.__('Open Sql Console'),
        icon: queryIcon.bindprops({ stylesheet: 'menuItem' }),
        execute: () => this._openConsole(dbid, '')
      });
      commands.addCommand('copy-name', {
        label: trans.__('Copy Name'),
        icon: copyIcon.bindprops({ stylesheet: 'menuItem' }),
        execute: () => Clipboard.copyToSystem(item.name)
      });
      menu.addItem({ command: 'open-console' });
      menu.addItem({ command: 'copy-name' });
      return menu;
    }

    if (item.type === 'table') {
      const dbid = ancestors[0]?.name || '';
      const schema = ancestors.find(a => a.type === 'db')?.name || '';
      const catalog = ancestors.find(a => a.type === 'catalog')?.name;
      const fqName = [catalog, schema, item.name].filter(Boolean).join('.');
      commands.addCommand('open-console', {
        label: trans.__('Open Sql Console'),
        icon: queryIcon.bindprops({ stylesheet: 'menuItem' }),
        execute: () =>
          this._openConsoleForTable(dbid, schema, item.name, catalog)
      });
      commands.addCommand('copy-name', {
        label: trans.__('Copy Table Name'),
        icon: copyIcon.bindprops({ stylesheet: 'menuItem' }),
        execute: () => Clipboard.copyToSystem(fqName)
      });
      commands.addCommand('open-dataframe', {
        label: trans.__('Open as DataFrame'),
        execute: () => this._openAsDataFrame(row)
      });
      menu.addItem({ command: 'open-console' });
      menu.addItem({ command: 'copy-name' });
      menu.addItem({ command: 'open-dataframe' });
      return menu;
    }

    if (item.type === 'col') {
      commands.addCommand('copy-name', {
        label: trans.__('Copy Column Name'),
        icon: copyIcon.bindprops({ stylesheet: 'menuItem' }),
        execute: () => Clipboard.copyToSystem(item.name)
      });
      menu.addItem({ command: 'copy-name' });
      return menu;
    }
    return null;
  }

  private _openConsole(dbid: string, sql: string, usedb?: string): void {
    const qmodel = new QueryModel({ dbid, schema: usedb, conn_readonly: true });
    newSqlConsole(qmodel, sql, this.props.jp_services);
  }

  private _openConsoleForTable(
    dbid: string,
    schema: string,
    table: string,
    catalog?: string
  ): void {
    const conn = getSqlModel()
      .get_list([])
      .find(c => c.name === dbid);
    const { sql, usedb } = tablePreviewSql(conn, catalog, schema, table);
    this._openConsole(dbid, sql, usedb);
  }

  private _delConn = async (name: string): Promise<void> => {
    const { trans } = this.props.jp_services;
    const result = await showDialog({
      title: trans.__('Are You Sure?'),
      body: trans.__('Delete Database Connection: ') + name,
      buttons: [Dialog.cancelButton(), Dialog.okButton()]
    });
    if (result.button.accept) {
      await getSqlModel().del_conn(name);
    }
  };
}

// Suppress unused-import warning for DB_LABEL — exported for use by other
// design-driven components (e.g. ConnForm pill labels) in a future pass.
export { DB_LABEL };
