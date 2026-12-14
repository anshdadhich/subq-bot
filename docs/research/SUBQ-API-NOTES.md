# Research: SubQ API

Source: https://docs.subq.ai (read Dec 13 2026).
What it is: the OpenAI-compatible API at `https://api.subq.ai/v1` serving SubQ Savant (long-context generation) and SubQ Snap (fast typed decisions).

## Model surface
- Savant: chat completions, streaming, structured outputs, function calling, file inputs (including documents and images per the docs index).
- Snap: decision endpoint for yes/no, choice and score questions with probabilities. Useful for cheap per-step routing.
- Also: Responses API, Conversations API, Files API, models listing.

## Function calling (the key contract for our tool loop)
- Tools are JSON Schema definitions in `tools`. Chat Completions nests them as `{ type: "function", function: { name, description, parameters, strict } }`.
- The assistant returns `tool_calls[]` with `id`, `function.name` and JSON-encoded `arguments`. Send results back as `{ role: "tool", tool_call_id, content }`, then call again with the full `messages[]`.
- Streaming: `delta.tool_calls[]` keyed by `index`, assemble by index exactly like the existing harness does.
- `tool_choice`: only `auto` (default) or `none`. Forcing a tool with `required` or a named function is not supported.
- Strict mode: set `strict: true` and use `additionalProperties: false` on every object, list every property in `required`, and express optional fields as a nullable type.
- A turn can contain zero, one or many calls, including parallel calls. Execute all of them before continuing, and cap the rounds.
- Docs best practices: clear names and descriptions, keep the tool list small, do not ask the model for values you already know, validate arguments before side effects.
- Model id examples from the site code: `subq-savant-latest` (our default), Snap for decisions.

## Patterns we adopt
1. Chat Completions + streaming with tool calls assembled by index.
2. Strict schemas for every tool so arguments validate before the sandbox runs them.
3. Snap for cheap routing decisions (simple vs complex step) and Savant for planning and reasoning.
4. Cap tool rounds and total calls per turn, and log every call and result.

## Pitfalls
- No forced tool calls: design prompts so the model wants to call the tool, and handle a plain-text answer.
- Strict mode is unforgiving: a missing `required` entry or `additionalProperties` silently rejects the schema.
- Resend the whole message list each round; there is no implicit server-side memory on Chat Completions.
