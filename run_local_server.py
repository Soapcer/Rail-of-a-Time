"""
Local static development server for Rail of a Time.

Note: Rail of a Time is 100% client-side and requires no Python backend on GitHub Pages.
This script simply serves the static files locally for PyCharm / browser testing.
"""

import http.server
import socketserver
import webbrowser

PORT = 8000

class QuietHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        '.js': 'application/javascript',
        '.mjs': 'application/javascript',
        '.css': 'text/css',
    }

if __name__ == "__main__":
    with socketserver.TCPServer(("127.0.0.1", PORT), QuietHandler) as httpd:
        url = f"http://127.0.0.1:{PORT}/index.html"
        print(f"Serving Rail of a Time at {url} (Ctrl+C to stop)")
        webbrowser.open(url)
        httpd.serve_forever()
