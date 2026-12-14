# Research: Playwright

Source: general Playwright knowledge plus the browser-use patterns (cross-checked against its codebase read).
What it is: cross-browser automation library (Chromium, Firefox, WebKit) with a high-level API for navigation, locators, input and screenshots.

## What matters for our bot
- **Locators over CSS**: `getByRole`, `getByLabel`, `getByText` are resilient to layout changes and map naturally onto the accessibility tree.
- **ARIA snapshot**: `locator.ariaSnapshot()` returns a YAML accessibility tree, excellent compact page text for an LLM. It is the Playwright-native cousin of browser-use's indexed DOM serialization.
- **Screenshots**: `page.screenshot({ type: "jpeg", quality })` for compact observations; set an explicit `viewport` and `deviceScaleFactor: 1` so model coordinates match CSS pixels.
- **Frames and shadow DOM**: locators pierce open shadow roots automatically; iframes need `frameLocator`.
- **CDP access**: `context.newCDPSession(page)` when we need raw Chrome DevTools commands (e.g. DOMSnapshot + AX tree like browser-use).
- **Inside Docker**: the sandbox image needs Chromium and the OS deps; launch with `--no-sandbox` in containers, and run headless unless a desktop is available.

## Patterns we adopt
1. A `browser` tool group over a single long-lived Playwright page per bot session: `browser_open`, `browser_snapshot` (aria snapshot plus URL/title), `browser_click` by role/name or by index from the snapshot, `browser_fill`, `browser_text`.
2. Element indexes assigned from one snapshot and mapped back to locators in the same step; re-snapshot after any navigation.
3. Screenshot observations at a fixed viewport, JPEG, to keep the payload small.
4. Batching several actions per model turn, with a re-snapshot only when the page changed.

## Pitfalls
- Element handles and indexes go stale on navigation or user input; always re-snapshot instead of trusting old references.
- Headless Chromium in a container needs `--no-sandbox` and the right libs, or it silently fails to launch.
- Screenshot pixels are scaled by deviceScaleFactor; a mismatch shifts every click.
- `waitForTimeout` masks races; wait for locators or load states instead.
