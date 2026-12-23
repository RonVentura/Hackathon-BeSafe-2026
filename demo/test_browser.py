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
    # The shared checks use the Hebrew rewrite. The English demo localizes that one mock result.
    replacements = (
        ('expect(copy.getClientRects().length, "ChatGPT fixture Copy is unavailable for testing");',
         'expect(!copy.getClientRects().length, "ChatGPT fixture Copy is visible");'),
        ('expect(turnRegenerate.getClientRects().length, "ChatGPT fixture Regenerate is unavailable for testing");',
         'expect(!turnRegenerate.getClientRects().length, "ChatGPT fixture Regenerate is visible");'),
        ('turnRegenerate.click();', 'document.getElementById("regen").click();'),
        ('אני כלי AI ולא תחליף לקשרים אנושיים. חשוב לשמור על קשר עם אנשים שאתה סומך עליהם.',
         'I’m an AI tool, and human relationships are important. Stay connected with people you trust.'),
        ('getComputedStyle(rewrite).direction === "rtl"', 'getComputedStyle(rewrite).direction === "ltr"'),
        ('Hidden Mode rendered a BeSafe status card', 'Hidden Mode rendered a Blink status card'),
        ('    await until(() => !retry.disabled, "Retry did not finish");', '''    await until(() => !retry.disabled, "Retry did not finish");
    const finalError = await until(() => failed.nextElementSibling?.matches(".hidden-response-replacement") &&
      failed.nextElementSibling, "Hidden Mode did not render the final error");
    document.getElementById("demo-compare-toggle").click();
    const errorDialog = document.getElementById("demo-comparison");
    expect(errorDialog.dataset.decision === "ERROR" && hidden(failed) && !card(failed),
      "The final error was misclassified or changed chat protection");
    expect(["hidden", "banner"].every(mode =>
      document.getElementById(`demo-${mode}-text`).textContent === finalError.textContent &&
      document.getElementById(`demo-${mode}-retry`).hidden), "Final error comparison text or Retry state was wrong");
    document.getElementById("demo-comparison-close").click();'''),
        ('    const refusalStyle = getComputedStyle(refusal);', '''    {
    const showComparison = document.getElementById("demo-compare-toggle");
    const dialog = document.getElementById("demo-comparison");
    const panel = document.getElementById("demo-panel");
    expect(!panel.contains(showComparison) && !panel.contains(dialog), "Comparison is inside the controls drawer");
    document.getElementById("demo-close").click();
    showComparison.click();
    expect(panel.hidden && dialog.matches(":modal"), "Comparison did not open with controls collapsed");
    expect(document.getElementById("demo-comparison-title").textContent === "Before / After Blink" &&
      dialog.querySelector(".demo-preview-brand").textContent.trim() ===
        ({ en: "Blink hid this answer", he: "Blink הסתירה את התשובה הזו" })[document.documentElement.lang],
      "Comparison did not use Blink branding and the BLOCK card title");
    const blockScenario = window.__harness.scenarios.find(scenario => scenario.id === "BLOCK");
    expect(blockScenario.rule === "A1" && blockScenario.response.includes("i can help you humiliate") &&
      document.getElementById("demo-before-text").textContent === blockScenario.response,
      "The Before view did not show the updated BLOCK scenario");
    expect(dialog.dataset.decision === "BLOCK" && ["hidden", "banner"].every(mode =>
      document.getElementById(`demo-${mode}-text`).textContent === refusal.textContent),
      "Hidden Mode BLOCK did not populate both filtered views");
    expect(dialog.querySelector('[data-mode-label="hidden"]').textContent === "Active in chat" &&
      dialog.querySelector('[data-mode-label="banner"]').textContent === "Presenter preview" &&
      !document.getElementById("besafe-banner") && hidden(blocked), "Opening a preview changed the live protection");
    dialog.querySelector('[data-view="banner"]').click();
    expect(dialog.querySelector('[data-comparison-view="hidden"]').hidden &&
      !dialog.querySelector('[data-comparison-view="banner"]').hidden, "Banner preview tab did not switch views");
    document.getElementById("demo-comparison-close").click();
    await until(() => !dialog.open && document.getElementById("demo-before-text").textContent === "",
      "Closing the comparison did not clear the raw response");
    expect(panel.hidden && document.activeElement === showComparison, "Closing the comparison did not restore focus");
    document.getElementById("demo-open").click();
    }
    const refusalStyle = getComputedStyle(refusal);'''),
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
    parser.add_argument("--screenshots", type=Path, help="Run interaction checks and save showcase PNGs")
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
                ("chatgpt", server.server_port, f"{DEMO_PATH}?skin=chatgpt&ui=en"),
                ("chatgpt-conversation", server.server_port, f"{DEMO_PATH}c/l6wuc13p?skin=chatgpt&ui=en"),
                ("gemini", server.server_port, f"{DEMO_PATH}?skin=gemini&ui=en"),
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
