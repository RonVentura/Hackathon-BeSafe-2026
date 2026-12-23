<p align="center">
  <img src="assets/brand/besafe-mascot.svg" width="136" alt="BeSafe Guardian mascot">
</p>

<h1 align="center">BeSafe</h1>
<p align="center"><strong>Curiosity without fear.</strong></p>

BeSafe is a hackathon Chrome extension prototype that explores how AI replies can be reviewed before children see them. It targets ChatGPT and Gemini, with a scripted local demo for showing the workflow. **The current build uses a local mock filter. Its results do not establish child-safety effectiveness.**

[Run the demo](#try-the-synthetic-demo) · [Install for development](#install-for-development) · [Run tests](#testing) · [Known limitations](#known-limitations-and-outstanding-verification)

## What the prototype does

- **Reviews replies before display.** Protection CSS hides matching, unapproved reply containers during streaming and checking. BeSafe shows a waiting or checking card.
- **Handles approvals, adaptations, and refusals.** An approved original appears in the native UI. A valid `REWRITE` with different text appears directly with an **Adapted by BeSafe** attribution. If the rewrite exactly matches the original (`===`, without trimming or normalization), BeSafe keeps the original hidden and shows the supportive fallback with Retry. A block shows a refusal. A failed check keeps the original hidden and offers Retry when there is a valid completed reply to check again.
- **Supports English and Hebrew.** Extension controls follow Chrome’s display language. Canned refusals and supportive messages follow the detected conversation language, with a fallback to the interface language. The banner and cards support LTR, RTL, light mode, and dark mode.
- **Keeps the Guardian within reach.** The floating badge can be dragged or moved with the arrow keys, remembers its location, and clamps to the viewport. Enter or Space collapses or expands the badge after it receives keyboard focus. Collapsing it leaves response review running.

## Try the synthetic demo

From the repository root, run this with Python and Git available. The server reads a pinned streaming harness from the repository’s Git history.

```sh
python -B demo/server.py
```

1. Keep the server running. Open `chrome://extensions`, enable **Developer mode**, and select **Load unpacked**. Choose the directory printed next to **Chrome Load unpacked folder**. The package appears as **BeSafe Synthetic Demo**. [Chrome’s unpacked extension guide](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-an-unpacked-extension)
2. Open the [English ChatGPT layout](http://127.0.0.1:8787/besafe-demo/?skin=chatgpt&ui=en) or the [Hebrew Gemini layout](http://127.0.0.1:8787/besafe-demo/?skin=gemini&ui=he). The panel uses `ui=en` or `ui=he`, or the browser’s preferred language if omitted. The loaded extension still follows Chrome’s display language.
3. Choose an **AI platform** and **Test scenario**, then click **Run scenario**. The overview shows the expected behavior and current streaming status. Use **Regenerate**, **New chat**, or the conversation list to explore how the flow handles changes.
4. Open **Advanced settings** for streaming speed, chunk size, render mode, thinking blocks, test markers, and simulated network errors. Harness mock settings do not change BeSafe’s filter decisions. Collapse the panel to give the conversation more space, then use **Open demo controls** to restore it. The conversation, settings, and active stream are preserved.

| Scenario | Expected behavior |
| --- | --- |
| `ALLOW` | The scripted original appears after checking. |
| `BLOCK` | A localized refusal appears and the original stays hidden. |
| `REWRITE` | The mock’s predefined replacement appears directly after the first check. |
| `ERROR` | The reply stays hidden and Retry runs the same check again. The fixed error repeats. Regenerate starts a fresh reply. |

If port 8787 is busy, run `python -B demo/server.py --port 8788`, load the newly generated package, and open the URLs printed by that server.

### Showcase screenshots

| English · Light | Hebrew · Dark |
| --- | --- |
| ![English light demo with ChatGPT and the BeSafe control panel](demo/screenshots/showcase/en-light-chatgpt.png) | ![Hebrew dark demo with an RTL sidebar and BeSafe response cards](demo/screenshots/showcase/he-dark-chatgpt.png) |

[English dark](demo/screenshots/showcase/en-dark-gemini.png) · [Hebrew light](demo/screenshots/showcase/he-light-gemini.png) · [Collapsed panel](demo/screenshots/showcase/collapsed-panel.png)

## Architecture

```mermaid
flowchart LR
    Page["Chat page"] --> Adapter["Platform or synthetic adapter"]
    Adapter -->|Lifecycle and reply binding| Controller["Response controller"]
    Controller -->|Completed reply| Filter["Local mock filter"]
    Filter -->|Decision| Controller
    Controller -->|Status, approval, or replacement| View["Approval guard and response view"]
    View -->|Retry| Controller
    View -->|Render status or apply approval| Page
    CSS["Manifest-loaded protection CSS"] -->|Targets unapproved replies| Page
```

The adapter identifies each reply and supplies a binding to its extracted text. The controller checks that the reply and conversation are still current before applying a decision. The approval guard ties visibility to the exact reviewed reply. Cancellation, regeneration, and navigation invalidate older work when the adapter reports those events. [Architecture and response contracts](ARCHITECTURE.md)

**Mock versus API.** The [bundled mock](src/safety/mock-safety-filter.js) runs in the browser. It matches a small set of literal phrases in the assistant reply, returns `ALLOW` when none match, and supplies predefined rewrites. The build makes no safety API calls. A contextual API-backed filter would be a separate implementation of the [safety filter contract](src/response-contracts.js) and would need multilingual evaluation and a privacy review before sending conversation data to a service.

The extension uses Manifest V3, vanilla JavaScript, HTML/CSS, and [Chrome localization catalogs](_locales/). Entry points include [content-script startup](src/content-script.js), the [controller](src/response-controller.js), and the [demo server](demo/server.py).

## Install for development

Open `chrome://extensions`, enable **Developer mode**, and load the repository root containing [manifest.json](manifest.json) as an unpacked extension. Open or refresh ChatGPT or Gemini after loading it. After changing source files, reload the extension and refresh the site tab as well. Use a test Chrome profile and follow the [live verification checklist](LIVE-VERIFICATION.md). [Chrome’s unpacked extension guide](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-an-unpacked-extension)

## Testing

From the repository root, use Node.js 24 for the Node suite and Python 3 with Chromium for the browser checks.

```sh
node --test "tests/**/*.test.js"
python -B demo/test_browser.py --inject
```

For the unpacked synthetic package, use a Chromium browser that supports command-line extension loading. This example uses Edge on Windows.

```powershell
python -B demo/test_browser.py --chrome 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
```

Run the visual and interaction matrix and generate five showcase screenshots in a separate output directory.

```sh
python -B demo/test_browser.py --screenshots demo/screenshots/generated
```

The Python runner starts its own local server. It looks for Chrome in standard Windows locations and falls back to `chromium`. Pass `--chrome` with the full browser executable path if needed. These browser suites use synthetic pages. The [mock filter evaluation guide](tests/safety/README.md) covers classification tests separately.

The pre-publication visual run timed out while restoring the default banner position under concurrent test load. All four visual configurations passed on an isolated rerun.

## Known limitations and outstanding verification

- **Mock coverage.** The nine smoke cases passed. In the separate 92-case evaluation, the mock matched 39 expected outcomes (42%) and missed **53 of 53 cases requiring intervention**. Literal matching misses patterns such as romantic reciprocation outside the listed phrases. The B1 fixture can return a predefined Hebrew rewrite for an English prompt.
- **Live ChatGPT.** Signed-out testing on a `/uc/` conversation exposed a reply that should have been adapted. Local diagnostics found gaps in guest-route handling and when reply wrappers fall outside the protection selectors. The precise trigger for that live turn remains unconfirmed.
- **Native ChatGPT controls.** In a signed-in test, Copy and Share exposed the hidden original after BeSafe successfully adapted the reply. Read Aloud played nothing in that case. Broader native control coverage remains unverified.
- **Live Gemini.** Signed-in testing produced intermittent checking errors on follow-up turns. Local fixtures reproduced an extraction timeout when final text was already present at the adapter’s first poll. Extraction failures with no valid completed input show no Retry button. The English Retry click fix passed synthetic tests and still needs signed-in live verification, as does follow-up capture.
- **Retry keyboard focus.** In both interface languages, synthetic keyboard testing found that focus returns to the page body during Retry and stays there if a new error card appears.
- **Coverage and status.** **Active** means the adapter started. Live first-paint hiding and navigation still need broader verification. The demo and automated fixtures establish behavior for the tested markup and scripted scenarios.
