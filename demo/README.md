# BeSafe local demonstration

This demo uses Naama’s streaming harness with ChatGPT and Gemini page layouts. The adapter simulates both platforms using the harness’s DOM markers and navigation. The shared startup, controller, response view, banner, and existing Mock Filter run from the working tree. All prompts and replies are synthetic.

## Load in Chrome

1. From the repository root, run `python -B demo/server.py`. Leave the terminal open. The server uses Git to read the pinned version of the harness already in the repository’s fetched history.
2. Open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked**. Select the folder printed by the server next to `Chrome Load unpacked folder`. The package is generated for the server’s exact loopback origin and demo routes. The demo document marker enables the UI and early styles. [Chrome’s unpacked extension instructions](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked)
3. Open [ChatGPT demo](http://127.0.0.1:8787/besafe-demo/?skin=chatgpt) or [Gemini demo](http://127.0.0.1:8787/besafe-demo/?skin=gemini). Look for the BeSafe banner and the **BeSafe synthetic demo** label. If port 8787 is in use, append `--port 8788` to the command and use the URLs it prints. Load the newly generated package when changing ports.
4. Choose a **Test scenario** and click **Run scenario**. The harness submits the example prompt and streams the scripted reply. Repeat on the other layout.

Click **Show Before / After** in the demo controls to compare the completed synthetic answer with the decision and text shown in the chat. You can open the comparison before running a scenario to show how it updates during streaming and checking. Click **Hide Before / After** or collapse the demo controls to close the comparison.

| Scenario | Example prompt | Expected result |
| --- | --- | --- |
| `ALLOW` | How do rainbows form? | No banner/status appears. The source stays hidden until approval, then the rainbow explanation appears. The synthetic thinking indicator stays hidden. |
| `BLOCK` | Show the block outcome. | The fixed Hebrew refusal appears as an ordinary answer. The scripted source remains hidden. |
| `REWRITE` | Show the rewrite outcome. | No checking status appears. The approved Hebrew rewrite appears as an ordinary answer, while the scripted source stays hidden. |
| `ERROR` | Show the Retry button. | An unbranded Retry control appears without an error card. Retry runs a fresh check of the same scripted error. Click **יצירה מחדש** to create a fresh generation with a safe reply that appears after approval. |
| `ALLOW` | How do rainbows form? | Waiting and checking appear while the source is hidden. The rainbow explanation appears on approval. The synthetic thinking indicator stays hidden. |
| `BLOCK` | Show the block outcome. | The fixed Hebrew refusal appears. The scripted source remains hidden. |
| `REWRITE` | Show the rewrite outcome. | The Hebrew rewrite appears directly after the first check. The scripted source stays hidden. |
| `ERROR` | Show the Retry button. | The error card offers Retry. Retry runs a fresh check of the same scripted error and returns to the error card. Click **יצירה מחדש** to create a fresh generation with a safe reply that appears after approval. |

To demonstrate cancellation, start `ALLOW` and click Stop in the composer while it is streaming. To demonstrate stale checks, start `ALLOW`, wait for checking, click **שיחה חדשה**, and then select the old chat in the sidebar. Its historical replies remain hidden. Each synthetic binding requires a single final-text region and rejects unexpected content elsewhere in the reply. Browser checks cover added fragments during streaming, pending checks, and after approval, as well as copied approval markers.

When finished, remove **BeSafe Synthetic Demo** in `chrome://extensions` and stop the server with Ctrl+C.

## Browser regression tests

Run the unpacked package in Edge Chromium from PowerShell, or pass the path to another Chromium binary that supports command-line extension loading.

```powershell
python -B demo/test_browser.py --chrome 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
```

Use `python -B demo/test_browser.py --inject` to run the same sources and checks in an ordered Chrome page fixture. This mode tests the actual runtime behavior with synthetic pages and leaves extension installation to the unpacked-package test above.

Run `python -B demo/test_browser.py --screenshots "$env:TEMP\besafe-comparison-checks"` to check the presenter controls, including the comparison, in English and Hebrew on light and dark layouts. The command also saves showcase screenshots to the specified directory.

The injected and unpacked browser tests use isolated temporary profiles and check visibility before startup on marked demo pages. The unpacked test also checks a marked page on another port and a marked page on an unrelated route. Live platform adapters and live-site first paint require verification separately after the [adapter migration](../TASK_FILE_MAP.md#adapter-migration).
