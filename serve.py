"""Local dev server for the circuit simulator that tells the browser never to cache files,
so a normal reload always picks up the latest code.  Usage:  python3 serve.py [port]"""
import http.server
import sys


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        self.send_header("Expires", "0")
        super().end_headers()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    try:
        server = http.server.ThreadingHTTPServer(("", port), NoCacheHandler)
    except OSError:
        sys.exit(f"Port {port} is already in use - the simulator is probably already running at "
                 f"http://localhost:{port}. Stop that one first, or pick another port: python3 serve.py 8766")
    print(f"Serving on http://localhost:{port}  (no caching)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
