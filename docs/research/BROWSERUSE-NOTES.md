# Research: browser-use

Source: `browser-use/browser-use` (MIT), cloned to `%TEMP%\opencode\browser-use` and read fully. Version 1.0.12, which is a rewrite ("a browser agent on Pydantic AI that writes Python against raw CDP").
What it is: a Python library for an autonomous browser agent. You give it a task and a chat model; it runs a step loop against Chrome over CDP.

## Architecture
- **The 0.x DOM serializer is gone.** There is no indexed-DOM selector map or index-to-element engine anymore (`browser_use/legacy.py`). The agent now works through a persistent Python REPL child process and free-form CDP/Python actions.
- **Observation** (`browser_use/ax.py`, `AxHelpers.state()`): walks Chrome's accessibility tree, flattens ignored nodes, keeps only visible actionable controls (those with a `backendDOMNodeId` and a control role or focusable with name/value/editable), prints headings, states, select options. Truncates to 3000 chars keeping 80% head and 20% tail (dialogs keep their Submit at the end). Handles are Chrome `backendNodeId`s, marked with `*` when new since the last look. A separate JPEG q70 screenshot can be attached as a native image.
- **Action execution**: resolve `backendNodeId` to a remote object, scroll into view, compute the element center in JS, hit-test for occlusion, then dispatch raw `Input.dispatchMouseEvent` press/release. Typing: click, detect focus moves to overlay inputs, `Input.insertText` for all but the last char, real key event for the last char, verify the value, never print passwords.
- **Step loop** (`browser_use/agent/loop.py`): Pydantic AI over the REPL. The model writes Python cells; `finish` or a plain answer stops it. `max_steps` and a run timeout bound it, and at 90% of the budget it flips into a delivery turn with delivery-only tools. No loop detection exists in 1.0.
- **Compaction** (`loop.py`): the transcript is kept whole; only the request is projected as `[checkpoint, recent messages]`. A summary checkpoint triggers at 75% of the char budget or 65% of the context window, is only accepted if it actually shrinks the request, and old images are pruned in batches to protect the prompt cache.
- **Settling** (`ax.py` `settle()`): waits for readyState, no in-flight network requests, and 80ms without DOM mutations, instead of sleeping.

## Patterns we adopt
1. Print only visible, actionable accessibility nodes with a durable DOM-backed handle, and mark newly seen ids.
2. Validate immediately before acting: scroll, compute center, check visibility/disabled/inert/viewport, hit-test, and on failure name the covering element and say that nothing was clicked.
3. Event-based settling (mutation quiet window + network idle) instead of sleeps.
4. Screenshot normalization at the boundary: cap count, resize, re-encode, and say why an image was dropped.
5. Compaction as a projected checkpoint, rejected if it does not shrink the request.
6. Secret-aware typing and streaming redaction of output.
7. One bounded retry per request with deadlines recomputed per attempt.

## Pitfalls
- Element ids expire on navigation or node replacement; never cache refs across observations, re-observe and map the error to "look again".
- Screenshots can hang on hidden tabs; probe visibility and cap the attempt.
- Never replay an action after a timeout: browser mutations persist while the worker state is lost, so an automatic retry can double-click or double-submit. Inspect before retrying.
