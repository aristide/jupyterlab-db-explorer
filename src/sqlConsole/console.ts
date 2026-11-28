import {
  MainAreaWidget,
  ToolbarButton,
  setToolbar,
  WidgetTracker,
  InputDialog,
  IThemeManager
} from '@jupyterlab/apputils';

import {
  ABCWidgetFactory,
  DocumentRegistry,
  DocumentWidget,
  IDocumentWidget,
  TextModelFactory,
  Context
} from '@jupyterlab/docregistry';

import { CodeEditor } from '@jupyterlab/codeeditor';

import { SplitPanel } from '@lumino/widgets';
import { toArray } from '@lumino/algorithm';

import { Signal } from '@lumino/signaling';
import {
  saveIcon,
  runIcon,
  stopIcon,
  tableRowsIcon,
  textEditorIcon
} from '@jupyterlab/ui-components';

import { IJpServices } from '../JpServices';
import { CommandIDs } from '../cmd_menu';
import { sqlIcon as queryIcon, sqlScIcon } from '../icons';
import { QueryModel, IQueryModel } from '../model';
import { ITableData } from '../interfaces';

import { ResultsTable } from './ResultsTable';
import { Editor, IEditor } from './editor';
import { RunStatus } from './toolbar';

let sqlConsoleFactory: SqlConsoleWidgetFactory;
let toolbarFactory: any;

// Set in setup_sql_console; used to locate the SQL console the user last
// worked in so the Variables panel can insert ${name} into it.
let _consoleTracker: WidgetTracker<IDocumentWidget<SqlConsoleWidget>> | null =
  null;
let _consoleApp: IJpServices['app'] | null = null;

export const SQL_CONSOLE_FACTORY = 'sql-console';

/**
 * Return the most relevant open SQL console, or null if none is open.
 * Prefers the last-focused `.sql` document console (the tracker's current
 * widget), then falls back to any SQL console in the main area.
 */
export function getActiveSqlConsole(): SqlConsoleWidget | null {
  const cur = _consoleTracker?.currentWidget;
  if (cur && !cur.isDisposed) {
    return cur.content;
  }
  if (_consoleApp) {
    const active: any = _consoleApp.shell.currentWidget;
    if (active instanceof SqlConsoleWidget) {
      return active;
    }
    if (active && active.content instanceof SqlConsoleWidget) {
      return active.content;
    }
    for (const w of toArray(_consoleApp.shell.widgets('main'))) {
      const content: any = (w as any).content ?? w;
      if (content instanceof SqlConsoleWidget) {
        return content;
      }
    }
  }
  return null;
}

/**
 * Insert `text` at the cursor of the active SQL console and focus it.
 * Returns false when no SQL console is open.
 */
export function insertIntoActiveSqlConsole(text: string): boolean {
  const sqlConsole = getActiveSqlConsole();
  if (!sqlConsole) {
    return false;
  }
  sqlConsole.editor.appendText(text);
  if (_consoleApp) {
    const owner = toArray(_consoleApp.shell.widgets('main')).find(
      w => w === sqlConsole || (w as any).content === sqlConsole
    );
    if (owner) {
      _consoleApp.shell.activateById(owner.id);
    }
  }
  sqlConsole.editor.widget.editor.focus();
  return true;
}

export class SqlConsoleWidget extends SplitPanel {
  constructor(
    queryModel: IQueryModel,
    context: DocumentRegistry.CodeContext | undefined,
    model: CodeEditor.IModel,
    jp_services: IJpServices
  ) {
    super({ orientation: 'vertical' });
    this._jp_services = jp_services;
    this.title.icon = sqlScIcon;
    this._context = context;
    this.queryModel = queryModel;

    this.editor = new Editor(
      model,
      jp_services.editorService.factoryService,
      () => this.queryModel.dbid
    );
    this.resultsTable = new ResultsTable();

    this.addWidget(this.editor.widget);
    this.addWidget(this.resultsTable.widget);
    // Hide the result panel until the first query runs — on a fresh
    // .sql file there's no data yet, so the editor takes the full
    // vertical space. `run()` reveals the panel and applies the
    // working split ratio.
    this.resultsTable.widget.hide();

    this.editor.execute.connect(this.run, this);
    if (this._context) {
      this._context?.ready.then(() => {
        const dbid = this.get_conn_from_content();
        if (dbid !== '') {
          queryModel.dbid = dbid;
        }
      });
    }
  }

  get_conn_from_content = (): string => {
    const line0 = this.editor.value.split('\n')[0];
    const match = line0?.match(/^--\s*conn:\s*(.*?)\s*$/);
    if (match) {
      return match[1];
    }
    return '';
  };

  dispose(): void {
    Signal.clearData(this);
    this.editor.dispose();
    this.resultsTable.dispose();
    super.dispose();
  }

  setDbid = (dbid: string): void => {
    this.queryModel.dbid = dbid;
    this.editor.updateConn(dbid);
  };

  set theme(theme: string) {
    this.resultsTable.theme = theme;
  }

  save = async (): Promise<void> => {
    const { trans } = this._jp_services;

    if (this._context) {
      await this._context.save();
      return;
    }

    if (this._context2) {
      this._context2.model.sharedModel.setSource(this.editor.value);
      await this._context2.save();
      return;
    }

    const browserPath = this._jp_services.fileBrowser?.model.path || '';
    const defaultPath = browserPath
      ? browserPath + '/untitled.sql'
      : 'untitled.sql';
    const result = await InputDialog.getText({
      title: trans.__('Please input sql file name'),
      text: defaultPath
    });

    if (result.button.accept) {
      if (!result.value) {
        return;
      }
      const fp = result.value as string;
      const { docManager } = this._jp_services;
      const textModelFactory = new TextModelFactory();
      //const m=await docManager.newUntitled({type:'file', ext:'.sql'})
      const context = new Context({
        manager: docManager.services,
        factory: textModelFactory,
        path: fp
      });
      await context.initialize(true);
      // for 3.6.x context.model.value.text = this.editor.value;
      context.model.sharedModel.setSource(this.editor.value);
      await context.save();

      this._context2 = context;
    }
  };

  stop = (): void => {
    if (this._is_running) {
      this.queryModel.stop();
    }
  };

  run = async (): Promise<void> => {
    if (this._is_running) {
      return;
    }
    const sql = this.editor.sql;
    if (sql.trim() === '') {
      return;
    }
    // First query of the session: reveal the result panel and split
    // the editor/result area at 1:2 so the column-profile strip has
    // room to render its full 156px card height + grid body. Without
    // this, a default split squeezes the strip and clips the cards.
    if (this.resultsTable.widget.isHidden) {
      this.resultsTable.widget.show();
      this.setRelativeSizes([1, 2]);
    }
    this._is_running = true;
    this.resultsTable.clear();
    const rc = await this.queryModel.query(sql);
    this._is_running = false;
    if (rc.status === 'OK') {
      this.lastSql = sql;
    }
    if (rc.status === 'OK' && rc.data !== undefined) {
      const data = rc.data as ITableData;
      this.resultsTable.setData(data, this.queryModel);
    }
  };

  /**
   * Read the last query that ran, or else the statement at the cursor, into
   * pandas in a new notebook cell (`sql:open-as-dataframe`).
   */
  openAsDataFrame = async (): Promise<void> => {
    const sql = this.lastSql || this.editor.sql;
    if (!sql.trim() || !this.queryModel.dbid) {
      return;
    }
    await this._jp_services.app.commands.execute(CommandIDs.openAsDataFrame, {
      connection: this.queryModel.dbid,
      sql,
      ...(this.queryModel.schema ? { database: this.queryModel.schema } : {})
    });
  };

  /** The statement of the last query that ran without an error. */
  lastSql = '';
  readonly editor: IEditor;
  readonly queryModel: IQueryModel;
  readonly resultsTable: ResultsTable;
  private _is_running = false;
  private readonly _jp_services: IJpServices;
  private _context?: DocumentRegistry.CodeContext;
  private _context2?: DocumentRegistry.CodeContext;
}

/**
 * A widget factory for SqlConsoleWidget.
 */
export class SqlConsoleWidgetFactory extends ABCWidgetFactory<
  IDocumentWidget<SqlConsoleWidget>
> {
  /**
   * Construct a new editor widget factory.
   */
  constructor(
    options: DocumentRegistry.IWidgetFactoryOptions<
      IDocumentWidget<SqlConsoleWidget>
    >,
    jp_services: IJpServices
  ) {
    super(options);
    this._jp_services = jp_services;
  }

  /**
   * Create a new widget given a context.
   */
  protected createNewWidget(
    context: DocumentRegistry.CodeContext
  ): IDocumentWidget<SqlConsoleWidget> {
    const qmodel = new QueryModel({});
    const content = new SqlConsoleWidget(
      qmodel,
      context,
      context.model,
      this._jp_services
    );
    const widget = new DocumentWidget({ content, context });
    return widget;
  }

  private _jp_services: IJpServices;
}

export function get_theme(themeManager: IThemeManager | null): string {
  const isLight =
    themeManager && themeManager.theme
      ? themeManager.isLight(themeManager.theme)
      : true;
  return isLight ? 'light' : 'dark';
}

export function setup_sql_console(
  jp_services: IJpServices,
  tracker: WidgetTracker<IDocumentWidget<SqlConsoleWidget>>
): void {
  const { trans, app } = jp_services;
  _consoleTracker = tracker;
  _consoleApp = app;

  const sqlFileType: DocumentRegistry.IFileType = {
    name: 'sql',
    displayName: trans.__('Sql File'),
    extensions: ['.sql'],
    mimeTypes: ['text/sql'],
    contentType: 'text/plain',
    fileFormat: 'text',
    icon: sqlScIcon
  };

  toolbarFactory = (wdg: IDocumentWidget<SqlConsoleWidget>) => {
    const sqlConsole = wdg.content;
    return [
      {
        name: 'save',
        widget: new ToolbarButton({
          icon: saveIcon,
          onClick: () => sqlConsole.save(),
          tooltip: trans.__('save')
        })
      },
      {
        name: 'format',
        widget: new ToolbarButton({
          icon: textEditorIcon,
          onClick: () => sqlConsole.editor.format(),
          tooltip: trans.__('Format SQL (Shift+Alt+F)')
        })
      },
      {
        name: 'run',
        widget: new ToolbarButton({
          icon: runIcon,
          onClick: () => sqlConsole.run(),
          tooltip: trans.__('Run Query')
        })
      },
      {
        name: 'stop',
        widget: new ToolbarButton({
          icon: stopIcon,
          onClick: () => sqlConsole.stop(),
          tooltip: trans.__('Stop Query')
        })
      },
      {
        name: 'dataframe',
        widget: new ToolbarButton({
          icon: tableRowsIcon,
          onClick: () => void sqlConsole.openAsDataFrame(),
          tooltip: trans.__(
            'Open as DataFrame: read the last query into pandas, in a new notebook cell'
          )
        })
      },
      {
        name: 'status',
        widget: new RunStatus({
          model: sqlConsole.queryModel,
          trans: jp_services.trans,
          onChange: (dbid: string) => sqlConsole.setDbid(dbid),
          rowsChanged: sqlConsole.resultsTable.rowsChanged
        })
      }
    ];
  };

  sqlConsoleFactory = new SqlConsoleWidgetFactory(
    {
      name: SQL_CONSOLE_FACTORY,
      modelName: 'text',
      fileTypes: ['sql'],
      defaultFor: ['sql'],
      readOnly: true,
      toolbarFactory
    },
    jp_services
  );

  sqlConsoleFactory.widgetCreated.connect((sender, widget) => {
    const { themeManager } = jp_services;
    // Notify the widget tracker if restore data needs to update.
    widget.context.pathChanged.connect(() => {
      void tracker.save(widget);
    });
    void tracker.add(widget);
    widget.content.theme = get_theme(themeManager);
  });

  app.docRegistry.addFileType(sqlFileType);
  app.docRegistry.addWidgetFactory(sqlConsoleFactory);
}

export function newSqlConsole(
  qmodel: QueryModel,
  init_sql: string,
  jp_services: IJpServices
): void {
  // find Widget by id — a console pinned to a specific database (qmodel
  // schema, e.g. a picked database of a no-default-db PostgreSQL connection)
  // is its own widget, so its SQL never runs against another database's
  // session.
  const { themeManager } = jp_services;
  const dbLabel = qmodel.schema
    ? `${qmodel.dbid} · ${qmodel.schema}`
    : qmodel.dbid;
  const id =
    'jp-sql-explorer:query' +
    qmodel.dbid +
    (qmodel.schema ? ':' + qmodel.schema : '');
  let widget = toArray(jp_services.app.shell.widgets()).find(
    widget => widget.id === id
  );
  if (widget && !widget.isDisposed) {
    if (init_sql !== '') {
      const sql = `;\n\n${init_sql}\n`;
      (
        (widget as MainAreaWidget).content as SqlConsoleWidget
      ).editor.appendText(sql);
    }
  } else {
    const sql = `-- conn: ${dbLabel}\n\n${init_sql}\n`;
    // for 3.6.x const model = new CodeEditor.Model({ value: sql });
    const model = new CodeEditor.Model();
    model.sharedModel.setSource(sql);
    const content = new SqlConsoleWidget(qmodel, undefined, model, jp_services);
    content.theme = get_theme(themeManager);
    widget = new MainAreaWidget({ content });
    setToolbar(widget, toolbarFactory);
    widget.id = id;
    widget.title.icon = queryIcon;
    widget.title.label = qmodel.isConnReadOnly
      ? dbLabel
      : jp_services.trans.__('SQL query');
    widget.title.closable = true;
  }

  if (!widget.isAttached) {
    // Attach the widget to the main work area if it's not there
    jp_services.app.shell.add(widget, 'main');
  }
  // Activate the widget
  jp_services.app.shell.activateById(widget.id);
}
