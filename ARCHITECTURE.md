# Chat Bodyguard - Shared Architecture

## 1. System Components

### ChatGPT Content Script
Extracts messages from ChatGPT and detects
response generation start, completion,
cancellation, and conversation changes.

### Gemini Content Script
Extracts messages from Gemini and detects
response generation start, completion,
cancellation, and conversation changes.

### Safety Filter
Analyzes the question, response, and relevant
conversation context to detect safety risks.

### User Interface
Hides original responses, displays status messages,
and presents approved or rewritten responses.

### Main Controller
Coordinates communication between the content
scripts, safety filter, and user interface.

### Testing
Verifies the system using safe and unsafe
conversation scenarios.



## 2. System Flow

1. The user submits a question to ChatGPT or Gemini.
2. The content script detects the start of a new response.
3. The main controller requests the UI to hide the
   response and display a waiting message.
4. The content script detects when the response is complete.
5. The main controller sends the question, complete
   response, and relevant conversation context to
   the safety filter.
6. The safety filter analyzes the content and returns
   a decision.
7. The main controller handles the decision:
   - ALLOW: Display the original response.
   - REWRITE: Display the rewritten response only
     after it passes another safety check.
   - BLOCK: Display a short refusal instead.
   - ERROR: Keep the original response hidden and
     offer a retry option.



## 3. Shared Data Structures

### Filter Input (FilterInput)

- question (string): The user's question.
- response (string): The complete AI response.
- history (array): Minimal relevant conversation
  history.

Each history item contains:
- role (string): "user" or "assistant".
- content (string): The message text.

If no relevant history is available, use an empty array.

### Filter Output (FilterResult)

- action (string): ALLOW, REWRITE, BLOCK, or ERROR.
- rules (array of strings): Detected safety rule IDs.
- severity (string): none, low, medium, high, or unknown.
- reason (string): A short explanation of the decision.
- rewrittenResponse (string or null): The modified
  response when the action is REWRITE.

### Response Tracking

- responseId (string): A unique identifier for
  each generated response.

The controller uses this identifier to match
filter results to the correct response.



## 4. Shared Interfaces

### 4.1 Content Script Events

- onResponseStart(responseId)
  Purpose: Notifies the controller when a new
           AI response starts.
  Parameters:
    - responseId (string): Unique response identifier.
  Returns: void.
  Called by: Content Script.
  Implemented by: Main Controller.

- onResponseComplete(responseId, data)
  Purpose: Notifies the controller when the AI
           response is complete and ready for filtering.
  Parameters:
    - responseId (string): Unique response identifier.
    - data (FilterInput): Question, complete response,
      and relevant conversation history.
  Returns: Promise<void>.
  Called by: Content Script.
  Implemented by: Main Controller.

- onResponseCancelled(responseId)
  Purpose: Notifies the controller when response
           generation is cancelled.
  Parameters:
    - responseId (string): Cancelled response identifier.
  Returns: void.
  Called by: Content Script.
  Implemented by: Main Controller.

- onConversationChange()
  Purpose: Notifies the controller when the user
           switches to another conversation.
  Parameters: None.
  Returns: void.
  Called by: Content Script.
  Implemented by: Main Controller.

- onResponseError(responseId)
  Purpose: Notifies the controller when an error
           occurs while extracting a response.
  Parameters:
    - responseId (string): Affected response identifier.
  Returns: void.
  Called by: Content Script.
  Implemented by: Main Controller.


### 4.2 Safety Filter Interface

- checkResponse(data)
  Purpose: Analyzes the provided content for safety
           risks and returns a filtering decision.
  Parameters:
    - data (FilterInput): Question, complete response,
      and relevant conversation history.
  Returns: Promise<FilterResult>.
  Called by: Main Controller.
  Implemented by: Safety Filter.


### 4.3 UI Interface

- hideResponse(responseId)
  Purpose: Hides the original AI response without
           interrupting its generation.
  Parameters:
    - responseId (string): Unique response identifier.
  Returns: void.
  Called by: Main Controller.
  Implemented by: UI.

- showStatus(responseId, status)
  Purpose: Displays the current processing status.
  Parameters:
    - responseId (string): Unique response identifier.
    - status (string): One of the values defined in
  Section 4.6.
  Returns: void.
  Called by: Main Controller.
  Implemented by: UI.

- showOriginalResponse(responseId)
  Purpose: Reveals the original response after
           receiving safety approval.
  Parameters:
    - responseId (string): Approved response identifier.
  Returns: void.
  Called by: Main Controller.
  Implemented by: UI.

- showReplacement(responseId, text)
  Purpose: Displays an approved rewritten response
           or a safe refusal instead of the original.
  Parameters:
    - responseId (string): Unique response identifier.
    - text (string): Replacement text to display.
  Returns: void.
  Called by: Main Controller.
  Implemented by: UI.


### 4.4 Main Controller Interface

- retryCheck(responseId)
  Purpose: Repeats the safety check when a previous
           filter check has failed.
  Parameters:
    - responseId (string): Identifier of the response
      that requires another safety check.
  Returns: Promise<void>.
  Called by: UI.
  Implemented by: Main Controller.


### 4.5 Interface Requirements

- Each response must have a unique identifier.

- Original responses must be hidden before any
  generated content becomes visible to the user.

- The original response must remain hidden
  until it passes the safety check.

- Rewritten responses must pass another safety
  check before being displayed.

- Outdated filter results must be ignored.

- Each regenerated response must receive
  a new unique response identifier.

- Cancelled or incomplete responses must not
  be displayed without safety approval.

- Waiting messages must be removed when
  the final result is displayed.

- If filtering fails, the original response
  must remain hidden.

- The same shared interfaces must be used
  for both ChatGPT and Gemini.


### 4.6 System Status Values

The controller and UI use the following
shared status values:

- STREAMING: The AI response is being generated.
- CHECKING: The response is being checked.
- RECHECKING: The rewritten response is being checked.
- ERROR: An error occurred during processing.
- CANCELLED: Response generation was cancelled.

The UI is responsible for displaying an appropriate
user-friendly message for each status.

Status messages must not expose unapproved content.



## 5. Filter Actions

The main controller handles the safety filter
decision according to the following actions:

### ALLOW

- Display the original AI response.
- Remove the waiting message.

### REWRITE

- Keep the original response hidden.
- Receive the rewritten response from the filter.
- Send the rewritten response for another safety
  check using the relevant conversation context.
- Display the rewritten response only if the
  second check returns ALLOW.
- If the second check returns REWRITE or BLOCK,
  display a predefined safe alternative message.
- If the second check fails or returns ERROR,
  follow the ERROR handling procedure.

### BLOCK

- Keep the original response hidden.
- Display a short and safe refusal message.
- Remove the waiting message.

### ERROR

- Keep the original response hidden.
- Display a neutral error message.
- Allow the user to retry the safety check.

### General Safety Requirements

- The controller must not expose unapproved content.
- Unknown or invalid filter results must be
  treated as ERROR.
- The controller must not override the safety
  filter's decision.



## 6. Error Handling

### Filter Failure

- Keep the original response hidden.
- Display a neutral error message.
- Allow the user to retry the safety check.

### Invalid Filter Result

- Validate the filter result before using it.
- Treat missing or invalid required fields as ERROR.

### Timeout

- Set a maximum waiting time for the safety check.
- Treat a timeout as ERROR.
- Ignore late results from expired checks.

### Cancelled Response

- Stop processing the cancelled response.
- Do not display unapproved partial content.

### Conversation Change

- Invalidate pending checks from the previous
  conversation.
- Ignore outdated filter results.

### Regenerated Response

- Assign a new unique response identifier.
- Invalidate the previous response check.
- Start a new safety check when generation
  is complete.

### Extraction Error

- Keep the unapproved response hidden.
- Display a neutral error message.

### General Safety Principle

The system must follow a fail-closed approach.
If a response cannot be safely verified,
it must not be displayed to the user.



## 7. System Integration

### Module Communication

- Each component is responsible for implementing
  its defined interfaces.

- Components communicate through the shared
  interfaces defined in Section 4.

- The main controller coordinates communication
  between the content scripts, safety filter,
  and UI.

- ChatGPT and Gemini use the same controller
  and shared interfaces.

### Script Loading Order

The proposed script loading order is:

1. User Interface and Response Protection.
2. Safety Filter.
3. Main Controller.
4. Platform-specific Content Script.

The required scripts and their loading order
must be configured in manifest.json.

Response protection must be activated before
unapproved content becomes visible.

### Initialization

- Response protection must be activated as early
  as possible, before unapproved content becomes
  visible to the user.

- All required components must be available
  before response processing begins.

- If initialization fails, unapproved responses
  must remain hidden.

### Filter Implementation

- The initial version uses a mock safety filter.

- The mock filter can later be replaced with
  a real safety filter without changing the
  shared interfaces.



## 8. Privacy and Data Handling

### Data Minimization

- Only collect information required for safety
  filtering.
- Use only the minimum relevant conversation history.

### Temporary Processing

- Keep conversation data in memory only for as
  long as necessary for filtering and retrying.
- Release unnecessary data after processing,
  cancellation, or conversation changes.

### Data Storage

- Do not persist conversation text by default.
- Do not store personal information unnecessarily.

### Logging

- If logging is required, use minimal local logs.
- Logs may include rule IDs, filter actions,
  and processing errors.
- Do not include conversation text in logs by default.

### External Services

- The mock filter must not send conversation
  data to external services.
- Any future external filter integration must
  be reviewed for privacy and data protection.