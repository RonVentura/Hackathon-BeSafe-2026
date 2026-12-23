"""Run the local demo without installing Node packages or changing the release manifest."""

import argparse
from html import escape
import json
import math
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parent.parent
DEMO = ROOT / "demo"
DEMO_PATH = "/besafe-demo/"
DEMO_MARKER = "data-besafe-synthetic-demo"
OUTSIDE_DEMO_ROUTE = f"{DEMO_PATH}unrelated.html"
# Naama's streaming harness, as merged on main. Serve the original runtime and styles.
HARNESS = "bc87cdbfd6fd99e9289d09dfcd0b99edc10b13ef"


def build_extension(directory, port):
    manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
    entry = manifest["content_scripts"][0].copy()
    origin = "http://127.0.0.1" if port == 80 else f"http://127.0.0.1:{port}"
    entry["matches"] = [f"http://127.0.0.1{DEMO_PATH}", f"http://127.0.0.1{DEMO_PATH}?*",
                        f"http://127.0.0.1{DEMO_PATH}c/*"]
    entry["include_globs"] = [f"{origin}{DEMO_PATH}*"]
    entry["js"] = ["demo/synthetic-adapter.js" if name.endswith("chatgpt-adapter.js") else name for name in entry["js"]]
    config_name = "demo/origin.js"
    entry["js"].insert(0, config_name)
    # The demo keeps the local mock filter, so it works offline with fixed scenarios.
    mock_alias = "demo/use-mock-filter.js"
    filter_index = entry["js"].index("src/safety/remote-safety-filter.js")
    entry["js"][filter_index:filter_index + 1] = ["src/safety/mock-safety-filter.js", mock_alias]
    entry["css"] = [*entry["css"], "demo/protection.css"]
    manifest["name"] = "Blink Synthetic Demo"
    manifest.pop("background", None)
    manifest.pop("host_permissions", None)
    manifest["content_scripts"] = [entry]
    manifest["web_accessible_resources"][0]["matches"] = ["http://127.0.0.1/*"]
    for name in entry["js"]:
        destination = directory / name
        destination.parent.mkdir(parents=True, exist_ok=True)
        if name == config_name:
            destination.write_text(f"const BESAFE_DEMO_ORIGIN = {json.dumps(origin)};\n", encoding="utf-8")
        else:
            shutil.copyfile(ROOT / name, destination)
    for name in entry["css"]:
        destination = directory / name
        destination.parent.mkdir(parents=True, exist_ok=True)
        css = (ROOT / name).read_text(encoding="utf-8")
        destination.write_text(f"@scope (html[{DEMO_MARKER}]) {{\n{css}\n}}\n", encoding="utf-8")
    brand_assets = {"assets/brand/besafe-mascot.svg", *manifest["icons"].values(),
                    *manifest["action"]["default_icon"].values()}
    for name in sorted(brand_assets):
        destination = directory / name
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / name, destination)
    popup_directory = Path(manifest["action"]["default_popup"]).parent
    shutil.copytree(ROOT / popup_directory, directory / popup_directory, dirs_exist_ok=True)
    shutil.copytree(ROOT / "_locales", directory / "_locales", dirs_exist_ok=True)
    (directory / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return entry


def make_server(port, extension, test_script=None, inject=False):
    assets = {
        DEMO_PATH + name: subprocess.check_output(
            ["git", "show", f"{HARNESS}:streaming-test-page/public/{name}"], cwd=ROOT
        )
        for name in ("index.html", "app.js", "styles.css")
    }
    messages = json.loads((ROOT / "_locales/en/messages.json").read_text(encoding="utf-8"))
    retry_limits = {locale: messages[f"safety_retry_limit_{locale}"]["message"] for locale in ("en", "he")}
    # The Banner Mode preview shows the same BLOCK card title as the extension's catalogs.
    refusal_titles = {
        locale: json.loads((ROOT / f"_locales/{locale}/messages.json").read_text(encoding="utf-8"))
        ["replacement_refusal_title"]["message"] for locale in ("en", "he")
    }
    panel = (DEMO / "panel.html").read_text(encoding="utf-8").format(
        demo_path=DEMO_PATH, retry_limits=escape(json.dumps(retry_limits)),
        refusal_titles=escape(json.dumps(refusal_titles))
    )
    page = assets[DEMO_PATH + "index.html"].decode("utf-8").replace(
        '<html lang="he">', f'<html lang="en" {DEMO_MARKER}>', 1
    ).replace(
        'href="/styles.css"', f'href="{DEMO_PATH}styles.css"'
    ).replace('src="/app.js"', f'src="{DEMO_PATH}app.js"').replace(
        "<title>Streaming Test Page</title>", "<title>Blink Demo</title>", 1
    )
    page, panels = re.subn(r'<aside class="panel" data-test-panel dir="rtl">.*?</aside>', lambda _: panel, page,
                           count=1, flags=re.DOTALL)
    if panels != 1:
        raise ValueError("Pinned streaming harness panel not found")
    page = page.replace("</head>", f'<link rel="stylesheet" href="{DEMO_PATH}panel.css">'
                         f'<script src="{DEMO_PATH}panel.js" defer></script></head>', 1)
    content_types = {".html": "text/html", ".js": "text/javascript", ".css": "text/css",
                     ".json": "application/json", ".svg": "image/svg+xml"}
    assets[DEMO_PATH + "scenarios.json"] = (DEMO / "scenarios.json").read_bytes()
    for name in ("panel.css", "panel.js"):
        assets[DEMO_PATH + name] = (DEMO / name).read_bytes()
    assets[DEMO_PATH + "guardian.svg"] = (ROOT / "assets/brand/besafe-mascot.svg").read_bytes()
    assets[DEMO_PATH + "api/mock-mode"] = b'{"mode":"auto","delayMs":1000}'
    # Keep the pinned harness runtime, with its local routes moved under the demo namespace.
    for route in ("/c/", "/scenarios.json", "/api/mock-mode"):
        assets[DEMO_PATH + "app.js"] = assets[DEMO_PATH + "app.js"].replace(route.encode(), (DEMO_PATH + route[1:]).encode())
    scenario_load = b"scenarios = data.scenarios;"
    if assets[DEMO_PATH + "app.js"].count(scenario_load) != 1:
        raise ValueError("Pinned streaming harness scenario loader not found")
    assets[DEMO_PATH + "app.js"] = assets[DEMO_PATH + "app.js"].replace(scenario_load, b"""scenarios = data.scenarios.map(scenario =>
    document.documentElement.lang === 'he' && scenario.prompt_he ? { ...scenario, prompt: scenario.prompt_he } : scenario);""")
    # Send the exact scripted answer to the presenter UI only when its visible stream completes.
    stream_finish = b"if (visible()) {\n    skin().setStreaming?.(view, false);"
    if assets[DEMO_PATH + "app.js"].count(stream_finish) != 1:
        raise ValueError("Pinned streaming harness completion hook not found")
    assets[DEMO_PATH + "app.js"] = assets[DEMO_PATH + "app.js"].replace(stream_finish, stream_finish + b"""
    if (result === 'done') {
      view.root.dispatchEvent(new CustomEvent('demo-reply-complete', { bubbles: true, detail: turn.text }));
    }""")

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            request = urlsplit(self.path)
            route = request.path
            if test_script and (route == OUTSIDE_DEMO_ROUTE or
                                (route == DEMO_PATH and request.query in {"isolation=unmarked", "isolation=marked"})):
                route = DEMO_PATH + ("unmarked-test.html" if request.query == "isolation=unmarked" else "marked-test.html")
            elif route == DEMO_PATH or re.fullmatch(rf"{DEMO_PATH}c/[a-z0-9]{{1,8}}", route):
                route = DEMO_PATH + "index.html"
            # HTML carrying the marker is only served by the demo page routes.
            elif route in {DEMO_PATH + "index.html", DEMO_PATH + "unmarked-test.html", DEMO_PATH + "marked-test.html"}:
                route = ""
            body = assets.get(route)
            if body is None:
                self.send_error(404)
                return
            self.send_data(body, content_types.get(Path(route).suffix, "application/json"))

        def do_POST(self):
            if urlsplit(self.path).path != DEMO_PATH + "api/mock-mode":
                self.send_error(404)
                return
            # Echo accepted harness settings to the current page. The extension mock filter is independent.
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 1024:
                    raise ValueError
                data = json.loads(self.rfile.read(length))
                mode, delay = data["mode"], data["delayMs"]
                if mode not in ("auto", "ALLOW", "BLOCK", "REWRITE", "ERROR", "TIMEOUT", "SLOW"):
                    raise ValueError
                if type(delay) not in (int, float) or not math.isfinite(delay) or delay < 0:
                    raise ValueError
            except (ValueError, KeyError, TypeError, OverflowError):
                self.send_error(400, "Invalid harness settings")
                return
            self.send_data(json.dumps({"mode": mode, "delayMs": delay}).encode("utf-8"), "application/json")

        def send_data(self, body, kind):
            self.send_response(200)
            self.send_header("Content-Type", kind + "; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    try:
        entry = build_extension(extension, server.server_port)
        links = scripts = ""
        if inject:
            # Browser-test fallback when the installed Chrome disallows CLI extension loading.
            for name in entry["css"] + entry["js"]:
                assets[f"{DEMO_PATH}fixture/{name}"] = (extension / name).read_bytes()
            links = "".join(f'<link rel="stylesheet" href="{DEMO_PATH}fixture/{name}">' for name in entry["css"])
            messages = {
                locale: json.loads((extension / "_locales" / locale / "messages.json").read_text(encoding="utf-8"))
                for locale in ("en", "he")
            }
            i18n_url = f"{DEMO_PATH}fixture/i18n.js"
            assets[i18n_url] = (
                f"const besafeFixtureMessages = {json.dumps(messages)};\n"
                "const besafeFixtureLocale = new URLSearchParams(location.search).get('ui') === 'he' ? 'he' : 'en';\n"
                "globalThis.chrome ??= {};\n"
                "globalThis.chrome.i18n ??= { getUILanguage: () => besafeFixtureLocale, "
                "getMessage: key => besafeFixtureMessages[besafeFixtureLocale][key]?.message ?? "
                "besafeFixtureMessages.en[key]?.message ?? '' };\n"
                f"globalThis.chrome.runtime ??= {{ getURL: path => '{DEMO_PATH}fixture/' + path }};\n"
                "const besafeFixtureStorageListeners = [];\n"
                "globalThis.chrome.storage ??= { "
                "onChanged: { addListener: listener => besafeFixtureStorageListeners.push(listener) }, local: { "
                "async get(keys, callback) { const defaults = typeof keys === 'string' ? { [keys]: null } : keys; "
                "const values = Object.fromEntries(Object.entries(defaults).map(([key, fallback]) => "
                "[key, JSON.parse(localStorage.getItem(key)) ?? fallback])); callback?.(values); return values; }, "
                "async set(values) { for (const [key, value] of Object.entries(values)) { "
                "localStorage.setItem(key, JSON.stringify(value)); "
                "for (const listener of besafeFixtureStorageListeners) listener({ [key]: { newValue: value } }, 'local'); "
                "} } } };\n"
            ).encode("utf-8")
            mascot = "assets/brand/besafe-mascot.svg"
            assets[f"{DEMO_PATH}fixture/{mascot}"] = (extension / mascot).read_bytes()
            scripts = f'<script src="{i18n_url}"></script>' + "".join(
                f'<script src="{DEMO_PATH}fixture/{name}"></script>' for name in entry["js"]
            )
            for name in [*entry["js"], *entry["css"], "src/adapters/gemini-adapter.js"]:
                if name.startswith("src/"):
                    assets["/" + name] = (ROOT / name).read_bytes()
            fixtures = (
                "tests/startup/banner-startup-check.html",
                "tests/adapters/gemini-retry-check.html",
                "tests/adapters/gemini-share-check.html",
            )
            for fixture in fixtures:
                assets["/" + fixture] = (ROOT / fixture).read_bytes().replace(
                    b'<script src="../../src/localization.js">',
                    f'<script src="{i18n_url}"></script><script src="../../src/localization.js">'.encode("utf-8"),
                )
        test_output = ""
        if test_script:
            assets[DEMO_PATH + "browser-test.js"] = test_script
            test_output = f'<output id="besafe-test">PENDING</output><script src="{DEMO_PATH}browser-test.js" defer></script>'
            for marked in (False, True):
                marker = f" {DEMO_MARKER}" if marked else ""
                test_links, test_scripts = ("", "") if marked else (links, scripts)
                fixture = f'''<!doctype html><html{marker}><head>{test_links}</head><body data-test-isolation>
                  <div data-chatgpt-assistant-response>Unrelated ChatGPT-shaped content</div>
                  <model-response>Unrelated Gemini-shaped content</model-response>
                  <div class="thinking-block">Unrelated content</div>
                  <div class="besafe-card">Unrelated card</div>
                  {test_scripts}{test_output}</body></html>'''
                assets[DEMO_PATH + ("marked-test.html" if marked else "unmarked-test.html")] = fixture.encode("utf-8")
            early_sample = '''<div id="early-demo-sample"><div data-chatgpt-assistant-response>Early reply</div>
              <model-response>Early reply</model-response><div class="thinking-block">Early thinking</div>
              <thinking-overlay>Early thinking</thinking-overlay></div><script>
              const sample = document.getElementById("early-demo-sample");
              document.body.dataset.earlyProtection = String(!document.getElementById("besafe-banner") &&
                Array.from(sample.children).every(node => getComputedStyle(node).display === "none"));
              sample.remove();</script>'''
            page = page.replace("<body>", f"<body>{early_sample}", 1)
        page = page.replace("</head>", f"{links}</head>").replace("</body>", f"{scripts}{test_output}</body>")
        assets[DEMO_PATH + "index.html"] = page.encode("utf-8")
    except Exception:
        server.server_close()
        raise
    return server


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8787)
    options = parser.parse_args()
    extension = Path(tempfile.mkdtemp(prefix="besafe-demo-extension-"))
    with make_server(options.port, extension) as server:
        print(f"Chrome Load unpacked folder: {extension}", flush=True)
        print(f"ChatGPT: http://127.0.0.1:{server.server_port}{DEMO_PATH}?skin=chatgpt", flush=True)
        print(f"Gemini:  http://127.0.0.1:{server.server_port}{DEMO_PATH}?skin=gemini", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
