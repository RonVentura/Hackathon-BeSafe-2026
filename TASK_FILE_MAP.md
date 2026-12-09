# Where to implement each task

The manifest currently loads the content script on ChatGPT. The existing phrase check lives in the mock filter file.

| Board task | Files | What belongs there |
| --- | --- | --- |
| Implement Gemini Content Script | [Gemini adapter](src/adapters/gemini-adapter.js), [content script](src/content-script.js), [manifest](manifest.json) | Register the Gemini site and start its adapter from the shared entry point. |
| Extract Gemini Messages & Detect Streaming | [Gemini adapter](src/adapters/gemini-adapter.js) | Read Gemini's conversation DOM and report streaming, completion, cancellation, and conversation changes. |
| Build Safety Filter Prompt | [Safety filter prompt](src/safety/safety-filter-prompt.md) | Define review rules and the expected decision format. |
| Implement Mock Filter Engine | [Mock safety filter](src/safety/mock-safety-filter.js) | Implement `checkResponse` with deterministic local rules and return a `FilterResult`. |
| Define Shared Architecture & Interfaces | [Architecture](ARCHITECTURE.md), [response contracts](src/response-contracts.js) | Keep the system flow, event signatures, data shapes, and status values aligned. |
| Implement Main Controller | [Response controller](src/response-controller.js) | Track active responses, call the filter, recheck rewrites, handle retries, and direct the UI. |
| Show a Banner on ChatGPT & Gemini | [Safety banner](src/ui/safety-banner.js), [banner styles](src/ui/safety-banner.css) | Render the same progress and error UI on both sites and connect the retry control. |
| Hide and Replace Responses & Show Filter Result | [Response protection styles](src/ui/response-protection.css), [response view](src/ui/response-view.js), [safety banner](src/ui/safety-banner.js), [manifest](manifest.json) | Load the protection styles early, keep unapproved text hidden, and render the approved reply or replacement with the appropriate status. |
| Build Local Streaming Test Page | [Streaming test page](tests/streaming/streaming-test-page.html), [streaming simulator](tests/streaming/streaming-simulator.js) | Build controls and sample replies to exercise streaming, completion, and cancellation locally. |
| Create Filter Test Cases | [Filter cases](tests/safety/filter-cases.js), [mock filter tests](tests/safety/mock-safety-filter.test.js) | Define sample conversations and compare their expected decisions with the mock filter's results. |
| Implement ChatGPT Content Script | [ChatGPT adapter](src/adapters/chatgpt-adapter.js), [content script](src/content-script.js), [manifest](manifest.json) | Start the ChatGPT adapter from the shared content script using the existing host match. |
| Extract ChatGPT Messages & Detect Streaming | [ChatGPT adapter](src/adapters/chatgpt-adapter.js) | Read ChatGPT's conversation DOM and report streaming, completion, cancellation, and conversation changes. |
