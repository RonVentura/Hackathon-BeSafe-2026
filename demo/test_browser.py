"""Run the two synthetic skins against headless Chromium with no npm dependencies."""

import argparse
from http.server import ThreadingHTTPServer
import os
from pathlib import Path
import re
import subprocess
import tempfile
from threading import Thread

from server import DEMO_PATH, OUTSIDE_DEMO_ROUTE, ROOT, make_server


def find_chrome():
    for root in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"):
        path = Path(os.environ.get(root, ".")) / "Google/Chrome/Application/chrome.exe"
        if path.is_file():
            return path
    return "chromium"


def demo_browser_checks():
    script = (ROOT / "tests/streaming/demo-browser-checks.js").read_text(encoding="utf-8")
    # Keep checking the hidden Copy control and exercise regeneration through the presenter sidebar.
    replacements = (
        ('expect(copy.getClientRects().length, "ChatGPT fixture Copy is unavailable for testing");',
         'expect(!copy.getClientRects().length, "ChatGPT fixture Copy is visible");'),
        ('expect(turnRegenerate.getClientRects().length, "ChatGPT fixture Regenerate is unavailable for testing");',
         'expect(!turnRegenerate.getClientRects().length, "ChatGPT fixture Regenerate is visible");'),
        ('turnRegenerate.click();', 'document.getElementById("regen").click();'),
    )
    for old, new in replacements:
        if script.count(old) != 1:
            raise ValueError(f"Shared demo browser check changed: {old}")
        script = script.replace(old, new)
    return script.encode("utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chrome", type=Path, default=find_chrome(), help="Path to a Chromium browser executable")
    parser.add_argument("--inject", action="store_true", help="Load the same scripts directly if Chrome blocks CLI extension installation")
    parser.add_argument("--screenshots", type=Path, help="Run interaction checks and save the five showcase PNGs")
    options = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="besafe-browser-") as temporary:
        temp = Path(temporary)
        if options.screenshots:
            with make_server(0, temp / "extension", inject=True) as server:
                Thread(target=server.serve_forever, daemon=True).start()
                try:
                    subprocess.run(["node", str(ROOT / "demo/visual-checks.mjs"), str(options.chrome),
                                    str(temp / "visual-profile"), f"http://127.0.0.1:{server.server_port}{DEMO_PATH}",
                                    str(options.screenshots.resolve())], check=True)
                finally:
                    server.shutdown()
            return
        with make_server(0, temp / "extension", demo_browser_checks(), options.inject) as server, \
             ThreadingHTTPServer(("127.0.0.1", 0), server.RequestHandlerClass) as other_origin:
            for fixture_server in (server, other_origin):
                Thread(target=fixture_server.serve_forever, daemon=True).start()
            cases = [
                ("chatgpt", server.server_port, f"{DEMO_PATH}?skin=chatgpt"),
                ("gemini", server.server_port, f"{DEMO_PATH}?skin=gemini"),
                ("unmarked-demo-route", server.server_port, f"{DEMO_PATH}?isolation=unmarked"),
            ]
            if not options.inject:
                cases += [
                    ("unrelated-route-with-marker", server.server_port, OUTSIDE_DEMO_ROUTE),
                    ("other-origin-with-marker", other_origin.server_port, f"{DEMO_PATH}?isolation=marked"),
                ]
            urls = [(name, f"http://127.0.0.1:{port}{path}") for name, port, path in cases]
            if options.inject:
                startup_fixture = f"http://127.0.0.1:{server.server_port}/tests/startup/banner-startup-check.html"
                urls += [(f"banner-startup-{mode}", f"{startup_fixture}?mode={mode}&ui={locale}")
                         for mode, locale in (("success", "en"), ("failure", "he"))]
                retry_fixture = f"http://127.0.0.1:{server.server_port}/tests/adapters/gemini-retry-check.html"
                urls += [(f"gemini-retry-{locale}", f"{retry_fixture}?ui={locale}") for locale in ("en", "he")]
                urls.append(("gemini-share", f"http://127.0.0.1:{server.server_port}/tests/adapters/gemini-share-check.html"))
            try:
                failed = False
                for name, url in urls:
                    args = [
                        str(options.chrome), "--headless", "--disable-gpu", "--disable-software-rasterizer",
                        "--disable-background-networking", "--no-first-run", "--virtual-time-budget=22000",
                        f"--user-data-dir={temp / name}", "--dump-dom",
                    ]
                    if not options.inject:
                        args.append(f"--load-extension={temp / 'extension'}")
                    args.append(url)
                    result = subprocess.run(args, capture_output=True, encoding="utf-8", errors="replace", timeout=35,
                                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
                    match = re.search(r'<output id="besafe-test">([^<]*)</output>', result.stdout)
                    status = match.group(1) if match else result.stderr[-2500:]
                    print(f"{name} ({'ordered script fixture' if options.inject else 'unpacked extension'}): {status}")
                    if result.returncode or status != "PASS":
                        failed = True
                if failed:
                    raise SystemExit(1)
            finally:
                server.shutdown()
                other_origin.shutdown()


if __name__ == "__main__":
    main()
