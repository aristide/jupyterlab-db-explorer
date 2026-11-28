import { JupyterFrontEnd } from '@jupyterlab/application';
import { Clipboard, Notification } from '@jupyterlab/apputils';
import { CommandRegistry } from '@lumino/commands';
import { ReadonlyPartialJSONObject } from '@lumino/coreutils';
import { ISignal } from '@lumino/signaling';
import { Menu, Widget } from '@lumino/widgets';
import { TranslationBundle } from '@jupyterlab/translation';
import { DEFAULT_BACKEND, DataFrameSource, dataframeCode } from './dataframe';
import { SqlModel } from './model';

export enum CommandIDs {
  sqlConsole = 'sql:console',
  sqlNewConn = 'sql:newconn',
  sqlClearPass = 'sql:clearpass',
  /**
   * Read a table or a query into a DataFrame, in a new cell below the active
   * cell of the notebook the analyst worked in last. Arguments: `connection`,
   * and either `table` with `schema` and `catalog`, or `sql` with `database`;
   * `limit` for a table (null reads every row), `name` for the variable and
   * `backend` for the library, the "DataFrame library" setting by default.
   * Other extensions can run it (README).
   */
  openAsDataFrame = 'sql:open-as-dataframe'
}

/** Just what the command uses of a notebook panel, without depending on @jupyterlab/notebook. */
interface INotebookLike extends Widget {
  content?: {
    activeCell?: {
      model: { sharedModel: { setSource(source: string): void } };
    } | null;
  };
}

function isNotebook(widget: Widget | null): widget is INotebookLike {
  return !!widget && !widget.isDisposed && widget.hasClass('jp-NotebookPanel');
}

function sourceOf(args: ReadonlyPartialJSONObject): DataFrameSource | null {
  const text = (key: string): string | undefined => {
    const value = args[key];
    return typeof value === 'string' && value ? value : undefined;
  };
  const connection = text('connection');
  const sql = text('sql');
  const table = text('table');
  if (!connection) {
    return null;
  }
  if (sql) {
    return { connection, sql, database: text('database') };
  }
  if (table) {
    return {
      connection,
      table,
      schema: text('schema'),
      catalog: text('catalog')
    };
  }
  return null;
}

export function addCommands(
  app: JupyterFrontEnd,
  model: SqlModel,
  trans: TranslationBundle,
  dataframeBackend: () => string = () => DEFAULT_BACKEND
): void {
  const { commands } = app;

  commands.addCommand(CommandIDs.sqlNewConn, {
    label: trans.__('New Connection'),
    caption: trans.__('Create New Database Connection'),
    execute: async () => {
      // This is now handled by the panel UI showing the ConnForm
      model.create_conn.emit({} as any);
    }
  });

  commands.addCommand(CommandIDs.sqlClearPass, {
    label: trans.__('Clear Passwd'),
    caption: trans.__('Clear temporary stored password'),
    execute: async () => {
      model.clear_pass();
    }
  });

  // The notebook the analyst worked in last: a click in the explorer's panel
  // keeps it current, and a SQL console in the main area does not replace it.
  let lastNotebook: INotebookLike | null = null;
  const shell = app.shell as JupyterFrontEnd.IShell & {
    currentChanged?: ISignal<unknown, { newValue: Widget | null }>;
  };
  shell.currentChanged?.connect((_, change) => {
    if (isNotebook(change.newValue)) {
      lastNotebook = change.newValue;
    }
  });

  commands.addCommand(CommandIDs.openAsDataFrame, {
    label: trans.__('Open as DataFrame'),
    caption: trans.__(
      'Read it into a DataFrame, in a new cell of the notebook'
    ),
    execute: async args => {
      const source = sourceOf(args);
      if (!source) {
        throw new Error(
          `${CommandIDs.openAsDataFrame} needs a connection, and a table or a query`
        );
      }
      const code = dataframeCode(source, {
        limit:
          args.limit === null
            ? null
            : typeof args.limit === 'number'
              ? args.limit
              : undefined,
        name: typeof args.name === 'string' ? args.name : undefined,
        backend:
          typeof args.backend === 'string' && args.backend
            ? args.backend
            : dataframeBackend()
      });
      const current = app.shell.currentWidget;
      const notebook = isNotebook(current)
        ? current
        : isNotebook(lastNotebook)
          ? lastNotebook
          : null;
      if (!notebook) {
        Clipboard.copyToSystem(code);
        Notification.info(
          trans.__(
            'No notebook is open: the code that reads it is on the clipboard.'
          ),
          { autoClose: 5000 }
        );
        return;
      }
      app.shell.activateById(notebook.id);
      await commands.execute('notebook:insert-cell-below');
      const cell = notebook.content?.activeCell;
      if (cell) {
        cell.model.sharedModel.setSource(code);
      } else {
        await commands.execute('notebook:replace-selection', { text: code });
      }
    }
  });
}

export function createMenu(
  commands: CommandRegistry,
  trans: TranslationBundle
): Menu {
  const menu = new Menu({ commands });
  menu.title.label = trans.__('Database');
  [CommandIDs.sqlNewConn, CommandIDs.sqlClearPass].forEach(command => {
    menu.addItem({ command });
  });

  return menu;
}
