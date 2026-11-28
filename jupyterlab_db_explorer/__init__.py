from ._version import __version__
from . import db


def __getattr__(name):
    # The handlers import the Jupyter server: a kernel that imports
    # jupyterlab_db_explorer.kernel does not need them.
    if name == "setup_handlers":
        from .handlers import setup_handlers

        return setup_handlers
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")

def _jupyter_labextension_paths():
    return [{
        "src": "labextension",
        "dest": "jupyterlab-db-explorer"
    }]

def _jupyter_server_extension_points():
    return [{
        "module": "jupyterlab_db_explorer"
    }]

def _load_jupyter_server_extension(server_app):
    """Registers the API handler to receive HTTP requests from the frontend extension.

    Parameters
    ----------
    server_app: jupyterlab.labapp.LabApp
        JupyterLab application instance
    """
    from .handlers import setup_handlers

    setup_handlers(server_app.web_app)
    name = "jupyterlab_db_explorer"
    server_app.log.info(f"Registered {name} server extension")


# For backward compatibility with notebook server - useful for Binder/JupyterHub
load_jupyter_server_extension = _load_jupyter_server_extension

