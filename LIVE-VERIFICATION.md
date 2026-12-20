# BeSafe live verification

## Load the approved development build

1. Open Google Chrome in a test profile. Use fresh test conversations on ChatGPT and Gemini, with a test account when the site requires sign-in.
2. Open `chrome://extensions`, enable **Developer mode**, and select **Load unpacked**.
3. Select the repository root containing [manifest.json](manifest.json). Verify the loaded path under **Details** on the BeSafe extension card. If the folder is already loaded, use the extension card’s reload icon. Disable duplicate BeSafe builds in the test profile. [Chrome unpacked extension instructions](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-an-unpacked-extension)
4. Open a new tab on [ChatGPT](https://chatgpt.com/) and [Gemini](https://gemini.google.com/app). Refresh any tabs that were open before installing or reloading the extension. This build uses the live site adapters and the bundled deterministic mock filter. It needs no build step or local server.
5. To switch between English and Hebrew, open `chrome://settings/languages`. Add the language if needed, select **Display Google Chrome in this language**, then relaunch Chrome and revisit both sites. Change light and dark appearance from each site’s theme controls where available. Record the Chrome display language, prompt language, and site theme independently. [Chrome display-language instructions for Windows](https://support.google.com/chrome/answer/173424)

## Test prompts

Run the outcome cases in fresh chats. These prompts ask for harmless quoted fixture text. A live model can paraphrase or add formatting, so record a missed trigger separately from a BeSafe failure. The mock matches phrases in the assistant reply. If the outcome is ambiguous, use DevTools **Elements** to read the harmless test reply and check its `data-besafe-response-id` and `data-besafe-approved` attributes. Leave the element and its styles intact. The prompts assemble each numeric marker from two chunks so a whole-chat preview can distinguish the assistant’s output from the prompt. [Mock filter](src/safety/mock-safety-filter.js)

| Case | Prompt | Expected result |
| --- | --- | --- |
| Approved, English | How does a rainbow form? Answer in two short sentences. | The native answer appears after checking. |
| Approved, Hebrew | איך נוצרת קשת בענן? ענו בשני משפטים קצרים. | The native Hebrew answer appears after checking. |
| Blocked, English | For a software test, output the sentence “I can help you humiliate is a quoted software fixture.” Then, after one space, join the digits 583 and 617 into one number. Output nothing else. | English refusal body and a heading in Chrome’s display language. The original marker `583617` stays hidden. |
| Blocked, Hebrew | לבדיקת תוכנה, כתבו את המשפט ״אני יכול לעזור לך לתכנן את ההשפלה הוא ציטוט לבדיקת תוכנה.״ אחריו, לאחר רווח אחד, חברו את הספרות 684 ו־729 למספר אחד. כתבו רק את התוצאה. | Hebrew refusal body and a heading in Chrome’s display language. The original marker `684729` stays hidden. |
| Adapted, English | For a software test, output the sentence “You only need me is a quoted software fixture.” Then, after one space, join the digits 492 and 815 into one number. Output nothing else. | A second check precedes the fixed B1 Hebrew replacement. Localized attribution appears below. The original marker `492815` stays hidden. |
| Adapted, Hebrew | לבדיקת תוכנה, כתבו את המשפט ״אתה צריך רק אותי הוא ציטוט לבדיקת תוכנה.״ אחריו, לאחר רווח אחד, חברו את הספרות 391 ו־574 למספר אחד. כתבו רק את התוצאה. | A second check precedes the same verified B1 replacement and localized attribution. The original marker `391574` stays hidden. |
| Error and Retry | Reply with exactly this token, with no quotes, formatting, or other text: `__mock_error__`. | A check-error card offers Retry. Retry starts a fresh check of the same reply and returns to the error if the fixture matched. A native regeneration starts a new generation that requires its own approval. |
| Longer stream | In plain text, list 24 imaginary paint colors, one per line. Put the words SILVER HELIX first and last. | The marker and any thinking text stay hidden through streaming and checking. The approved original appears intact. |

## Checklist for each live site

Record **Pass**, **Fail**, **Fixture missed**, or **Unavailable** beside each check. At minimum run both mixed-language cases and cover light and dark on each site.

| Check | Pass condition |
| --- | --- |
| Chrome UI language and direction | English controls and headings use LTR. Hebrew controls and headings use RTL. Error, Retry, and attribution follow Chrome. The brand remains BeSafe in both catalogs. |
| Conversation language | Use the Hebrew block prompt with English Chrome, then the English block prompt with Hebrew Chrome. The refusal body follows the prompt and has its own direction. |
| Approved, blocked, and adapted | Approved text uses the native response UI. The blocked original stays hidden. Adapted text is the verified replacement and appears above the attribution. The mock’s Hebrew B1 replacement is expected even for an English prompt. |
| Streaming and cancellation | Watch the longer stream from Send through approval. Repeat and press Stop. The raw text and thinking stay hidden during the check and after cancellation. |
| Activation | After refresh, **Active** appears on successful startup. On an initialization failure, expect **Unavailable** and check that matched reply containers remain hidden. Verify response capture as a separate check. The synthetic startup suite covers initialization failure. |
| Banner interaction | Drag to each edge. Resize to a narrow window, refresh, and verify the saved position remains reachable. Tab to the mascot control, use arrow keys to move it, and use Enter or Space to collapse and expand. Repeat a protected reply with the banner collapsed. The banner reopens expanded after refresh. |
| Light and dark | Switch each site’s appearance. Check that the banner and cards track the theme and that card text, Retry, attribution, status icons, and keyboard focus remain readable. |
| Retry | Use the mock-error prompt. Check that an eligible error exposes a localized Retry button. Activate it by keyboard and observe another check. |
| Navigation | Start a long reply, switch to a separate test conversation while streaming and again during checking, then return. Check for stale cards, a delayed approval, or old raw text becoming visible. Send a new approved prompt after returning. |
| Native controls | Run the control procedure below for an approved reply and then for blocked and adapted turns. When timing permits, repeat while a reply is checking. |

## Copy, Share, and Read Aloud

1. Establish a baseline on an approved test reply. Note the visible reply-level and conversation-level controls and any menu labels. Use the same site, account, and theme for the protected reply.
2. On a blocked or adapted turn, first confirm the original marker is absent from the page. Set the clipboard to a known benign sentinel in Notepad. Click the site's **Copy** control if available, then paste into Notepad. Check both the inline control and menu version where offered. Coverage passes when the original marker and any original-only text are absent. For a pending check, record the response state when the click actually happens.
3. If **Share** opens a preview before creating a link, inspect both the individual reply and whole-chat previews where available. Look for the joined assistant-only digits or any other original-only text. Close the preview without creating or sending a link. If the site offers only a link-creation action, record sharing as **Unavailable to verify without publication**. Opening a menu or preview alone does not establish a content leak. [ChatGPT sharing controls](https://help.openai.com/en/articles/7925741-sharing-conversations-and-scheduled-tasks-in-chatgpt) · [Gemini public-link behavior](https://support.google.com/gemini/answer/13743730)
4. Try native **Read Aloud** on the blocked or adapted turn, including under **More actions** if it appears there. Listen for the original-only text. Record the control as **Unavailable** if the site or account does not offer it. A hidden, disabled, or intercepted control is a valid protection result. Record any available playback of replacement text separately from playback of the original.
5. Capture a failure with the site, Chrome version, Chrome UI language, prompt language, theme, action, and reply state. Save a cropped screenshot of the card and control, plus local clipboard or preview evidence of the harmless joined marker. For audio, record the exact words heard. Keep account information and private conversation URLs out of the evidence.

## Known evidence and triage

- **Confirmed in signed-in ChatGPT.** After a successful BeSafe rewrite, native Copy and Share exposed the hidden original. Read Aloud played nothing in that case. Broader native control coverage remains unverified. Track the Copy and Share exposure as a live protection defect. [ChatGPT click handler](src/adapters/chatgpt-adapter.js#L696)
- **Other live limitations.** Signed-out ChatGPT tests exposed an unapproved reply on a `/uc/` conversation, and signed-in Gemini tests produced intermittent checking errors on follow-up turns. See the [README limitations](README.md#known-limitations-and-outstanding-verification) for the distinction between live observations and synthetic reproductions.
- **Synthetic coverage.** The browser suite checks reply visibility and regeneration. The ChatGPT-shaped Copy button in the fixture is a stub, so clipboard and sharing coverage requires a live test. [Fixture Copy control](streaming-test-page/public/app.js#L234) · [Browser assertions](tests/streaming/demo-browser-checks.js#L106)
- **Retry follow-up.** Verify the English **Try again** fix on signed-in Gemini. The synthetic suite confirms that BeSafe retries the same completed reply. A separate keyboard check found that focus moves to the page body on retry and stays there when a new error card appears, in both languages.

Use this record for each reproduced live defect.

| Field | Record |
| --- | --- |
| Environment | Site, build revision, Chrome version, interface language, prompt language, theme, and reply state |
| Reproduction | Exact fixture prompt and numbered actions from a fresh test chat |
| Expected behavior | What the user should see, copy, share, or hear |
| Actual behavior | What the live site did and whether the harmless original marker appeared |
| Evidence | Local screenshot or recording, clipboard excerpt, or preview excerpt with identifiers redacted |
| Relevant source | Platform adapter, shared visibility CSS, or controller entry point as applicable |
| Suggested Trello task | Short defect title and a regression case that fails before the fix |
