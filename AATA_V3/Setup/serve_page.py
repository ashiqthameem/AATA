"""Serves AATA's page to this computer only: serve_page.py PORT, from the App folder.

Same as Python's own "http.server", but the file types are fixed. On Windows that one reads them
from the registry, where another program can have set .js to plain text; browsers then refuse to
run AATA's code and the page stays empty. Browsers are also told to check for a newer page each time.
"""
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer


class PageHandler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".html": "text/html",
        ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2",
    }

    def end_headers(self):
        # The browser may keep a copy, but must ask if it is still current. Without this it can run
        # yesterday's page after an update.
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), PageHandler).serve_forever()
