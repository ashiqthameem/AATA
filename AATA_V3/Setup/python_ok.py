# Prints this Python's version. Exit code 0 when it can run AATA, 1 when it cannot. Old Pythons run this file too, so
# keep the syntax plain. Every package in App/requirements.txt has ready-made files for
# OLDEST to NEWEST (checked on PyPI for Mac and Windows on 2026-12-20).
import sys

OLDEST = (3, 12)
NEWEST = (3, 15)


def suitable():
    if not OLDEST <= sys.version_info[:2] <= NEWEST:
        return False
    if sys.version_info[3] != "final" or sys.maxsize <= 2 ** 32:
        return False
    if sys.platform == "win32" and "MSC" not in sys.version:
        return False  # the MSYS2 kind, which cannot use the normal Windows packages
    import sysconfig
    if sysconfig.get_config_var("Py_GIL_DISABLED"):
        return False
    import ensurepip, sqlite3, ssl, venv  # noqa: F401,E401
    return True


try:
    ok = suitable()
except Exception:
    ok = False
print("%d.%d.%d" % sys.version_info[:3])
sys.exit(0 if ok else 1)
