export interface NodeHandle {
  ref: string;
  tag: string;
  role: string;
  name: string;
  text: string;
  href?: string;
  inputType?: string;
  value?: string;
  disabled: boolean;
  isNew: boolean;
}

export type PageActionInput =
  | { kind: "snapshot"; maxLines: number }
  | { kind: "inspect"; ref: string }
  | { kind: "focus"; ref: string }
  | { kind: "select"; ref: string; value: string }
  | { kind: "value"; ref: string }
  | { kind: "text"; ref?: string }
  | { kind: "probe" };

export type PageActionResult =
  | { kind: "snapshot"; url: string; title: string; lines: string[]; refs: string[]; truncated: boolean }
  | { kind: "inspect"; ok: true; handle: NodeHandle; center: { x: number; y: number }; disabled: boolean }
  | { kind: "inspect"; ok: false; reason: string }
  | { kind: "focus"; ok: true; handle: NodeHandle }
  | { kind: "focus"; ok: false; reason: string }
  | { kind: "select"; ok: true; handle: NodeHandle; value: string }
  | { kind: "select"; ok: false; reason: string }
  | { kind: "value"; handle: NodeHandle; value: string }
  | { kind: "text"; text: string }
  | { kind: "probe"; doc: string; mutations: number; readyState: string; url: string };

interface RefBook {
  next: number;
  seen: Set<string>;
  byRef: Map<string, Element>;
}

interface RefWindow extends Window {
  __subqRefs?: RefBook;
  __subqMutations?: { doc: string; count: number };
}

export const pageAction = (input: PageActionInput): PageActionResult => {
  const w = window as RefWindow;
  const CONTROL_ROLES = [
    "button",
    "link",
    "textbox",
    "searchbox",
    "checkbox",
    "radio",
    "combobox",
    "listbox",
    "option",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "tab",
    "switch",
    "slider",
    "spinbutton",
    "treeitem",
  ];

  if (w.__subqMutations === undefined || w.__subqRefs === undefined) {
    w.__subqRefs = { next: 1, seen: new Set<string>(), byRef: new Map<string, Element>() };
    w.__subqMutations = { doc: Math.random().toString(36).slice(2), count: 0 };
    const state = w.__subqMutations;
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes" && record.attributeName === "style") continue;
        state.count += 1;
      }
    });
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    document.addEventListener("input", () => {
      state.count += 1;
    }, true);
    document.addEventListener("change", () => {
      state.count += 1;
    }, true);
  }
  const book = w.__subqRefs;
  const mutationState = w.__subqMutations;

  const roleOf = (tag: string, inputType: string | undefined): string => {
    if (tag === "a") return "link";
    if (tag === "button" || tag === "summary") return "button";
    if (tag === "input") {
      if (inputType === "checkbox") return "checkbox";
      if (inputType === "radio") return "radio";
      if (inputType === "submit" || inputType === "button" || inputType === "reset") return "button";
      if (inputType === "search") return "searchbox";
      if (inputType === "range") return "slider";
      if (inputType === "number") return "spinbutton";
      return "textbox";
    }
    if (tag === "textarea") return "textbox";
    if (tag === "select") return "combobox";
    return tag;
  };

  const isHeading = (tag: string): boolean => tag === "h1" || tag === "h2" || tag === "h3" || tag === "h4" || tag === "h5" || tag === "h6";

  const accessibleName = (element: Element): string => {
    const aria = element.getAttribute("aria-label");
    if (aria !== null && aria.trim().length > 0) return aria.trim();
    const labelled = (element as HTMLInputElement).labels?.[0]?.textContent;
    if (labelled !== undefined && labelled.trim().length > 0) return labelled.trim().replace(/\s+/g, " ");
    const placeholder = element.getAttribute("placeholder");
    if (placeholder !== null && placeholder.trim().length > 0) return placeholder.trim();
    return (element.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 80);
  };

  const isVisible = (element: Element): boolean => {
    const rect = element.getBoundingClientRect();
    const style = window.getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };

  const isInteractive = (element: Element, role: string): boolean =>
    CONTROL_ROLES.includes(role) || element.hasAttribute("onclick") || element.getAttribute("tabindex") !== null;

  const handleFor = (element: Element, tag: string, role: string): NodeHandle => {
    let ref: string | undefined;
    for (const [key, value] of book.byRef) {
      if (value === element) {
        ref = key;
        break;
      }
    }
    if (ref === undefined) {
      ref = "e" + book.next;
      book.next += 1;
      book.byRef.set(ref, element);
    }
    const inputType = tag === "input" ? (element as HTMLInputElement).type : undefined;
    const handle: NodeHandle = {
      ref,
      tag,
      role,
      name: accessibleName(element),
      text: (element.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 120),
      disabled: (element as HTMLInputElement).disabled === true || element.getAttribute("aria-disabled") === "true",
      isNew: !book.seen.has(ref),
    };
    if (tag === "a") handle.href = (element as HTMLAnchorElement).href;
    if (inputType !== undefined) handle.inputType = inputType;
    const value = (element as HTMLInputElement).value;
    if (typeof value === "string" && value.length > 0 && inputType !== "password") handle.value = value.slice(0, 120);
    return handle;
  };

  const walk = (): { handle: NodeHandle; element: Element; heading?: string }[] => {
    const found: { handle: NodeHandle; element: Element; heading?: string }[] = [];
    const visit = (element: Element): void => {
      for (const child of Array.from(element.children)) {
        if (!isVisible(child)) continue;
        const tag = child.tagName.toLowerCase();
        if (isHeading(tag)) {
          const text = (child.textContent ?? "").trim().replace(/\s+/g, " ");
          if (text.length > 0) {
            found.push({
              handle: { ref: "", tag, role: "heading", name: text, text, disabled: false, isNew: false },
              element: child,
              heading: text,
            });
          }
        }
        const inputType = tag === "input" ? (child as HTMLInputElement).type : undefined;
        const role = roleOf(tag, inputType);
        if (isInteractive(child, role)) {
          found.push({ handle: handleFor(child, tag, role), element: child });
          continue;
        }
        visit(child);
      }
    };
    if (document.body !== null) visit(document.body);
    return found;
  };

  const resolve = (ref: string): { handle: NodeHandle; element: Element } | undefined => {
    const element = book.byRef.get(ref);
    if (element === undefined || !element.isConnected) return undefined;
    for (const entry of walk()) {
      if (entry.handle.ref === ref) return entry;
    }
    return { handle: handleFor(element, element.tagName.toLowerCase(), roleOf(element.tagName.toLowerCase(), undefined)), element };
  };

  if (input.kind === "probe") {
    return {
      kind: "probe",
      doc: mutationState.doc,
      mutations: mutationState.count,
      readyState: document.readyState,
      url: location.href,
    };
  }

  if (input.kind === "snapshot") {
    const lines: string[] = [];
    const refs: string[] = [];
    for (const entry of walk()) {
      if (entry.heading !== undefined) {
        lines.push(`## ${entry.heading}`);
        continue;
      }
      const handle = entry.handle;
      refs.push(handle.ref);
      const marker = handle.isNew ? "*" : "";
      const disabled = handle.disabled ? " (disabled)" : "";
      const value = handle.value !== undefined && handle.value.length > 0 ? ` = "${handle.value}"` : "";
      const href = handle.href !== undefined && handle.href.length > 0 ? ` -> ${handle.href}` : "";
      lines.push(`${marker}[${handle.ref}] ${handle.role} "${handle.name}"${value}${disabled}${href}`);
    }
    for (const ref of refs) book.seen.add(ref);
    const budget = input.maxLines;
    let capped = lines;
    let truncated = false;
    if (lines.length > budget) {
      truncated = true;
      const head = Math.max(1, Math.floor(budget * 0.8));
      const tail = Math.max(0, budget - head - 1);
      capped = [
        ...lines.slice(0, head),
        `... ${lines.length - head - tail} lines omitted, narrow the page or scroll ...`,
        ...(tail > 0 ? lines.slice(lines.length - tail) : []),
      ];
    }
    return { kind: "snapshot", url: location.href, title: document.title, lines: capped, refs, truncated };
  }

  if (input.kind === "inspect") {
    const entry = resolve(input.ref);
    if (entry === undefined) return { kind: "inspect", ok: false, reason: `${input.ref} is gone (element removed or page changed), take a new snapshot` };
    entry.element.scrollIntoView({ block: "center", inline: "center" });
    const rect = entry.element.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) {
      return { kind: "inspect", ok: false, reason: `${input.ref} is outside the viewport after scrolling, nothing was clicked` };
    }
    const hit = document.elementFromPoint(x, y);
    const receives =
      hit !== null &&
      (hit === entry.element ||
        entry.element.contains(hit) ||
        hit.contains(entry.element) ||
        hit.tagName.toLowerCase() === "label");
    if (!receives && hit !== null) {
      const named = hit.closest("[aria-label], button, a, [role]") ?? hit;
      const role = named.getAttribute("role") ?? named.tagName.toLowerCase();
      const name = named.getAttribute("aria-label") ?? (named.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 60);
      return {
        kind: "inspect",
        ok: false,
        reason: `${input.ref} is covered by ${role} "${name}"; nothing was clicked`,
      };
    }
    return { kind: "inspect", ok: true, handle: entry.handle, center: { x, y }, disabled: entry.handle.disabled };
  }

  if (input.kind === "focus") {
    const entry = resolve(input.ref);
    if (entry === undefined) return { kind: "focus", ok: false, reason: `${input.ref} is gone, take a new snapshot` };
    entry.element.scrollIntoView({ block: "center" });
    (entry.element as HTMLElement).focus();
    return { kind: "focus", ok: true, handle: entry.handle };
  }

  if (input.kind === "select") {
    const entry = resolve(input.ref);
    if (entry === undefined) return { kind: "select", ok: false, reason: `${input.ref} is gone, take a new snapshot` };
    const element = entry.element;
    if (!(element instanceof HTMLSelectElement)) return { kind: "select", ok: false, reason: `${input.ref} is a ${entry.handle.role}, not a select` };
    const option = Array.from(element.options).find((candidate) => candidate.value === input.value || candidate.label === input.value);
    if (option === undefined) {
      const available = Array.from(element.options).map((candidate) => candidate.value).join(", ");
      return { kind: "select", ok: false, reason: `no option "${input.value}"; available: ${available}` };
    }
    element.value = option.value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return { kind: "select", ok: true, handle: entry.handle, value: element.value };
  }

  if (input.kind === "value") {
    const entry = resolve(input.ref);
    if (entry === undefined) return { kind: "value", handle: { ref: input.ref, tag: "", role: "", name: "", text: "", disabled: false, isNew: false }, value: "" };
    const element = entry.element as HTMLInputElement;
    return { kind: "value", handle: entry.handle, value: element.type === "password" ? "" : (element.value ?? "") };
  }

  if (input.ref !== undefined) {
    const entry = resolve(input.ref);
    if (entry === undefined) return { kind: "text", text: `${input.ref} is gone, take a new snapshot` };
    return { kind: "text", text: (entry.element.textContent ?? "").trim().slice(0, 4_000) };
  }
  return { kind: "text", text: (document.body?.innerText ?? "").slice(0, 20_000) };
};
