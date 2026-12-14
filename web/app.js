const $ = (id) => document.getElementById(id);
const chat = $("chat");
const actions = $("actions");
const approvals = $("approvals");
const live = $("live");
const memoryList = $("memory");
const status = $("status");
const send = $("send");
const stop = $("stop");
const take = $("take");
const release = $("release");
const botInput = $("bot");

let botId = "demo";
let afterSeq = 0;
let source = null;
let connected = false;

const post = async (path, body) => {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? response.statusText);
  return data;
};

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const addMessage = (role, text) => {
  if (!text) return;
  chat.append(el("div", "msg " + role, text));
  chat.scrollTop = chat.scrollHeight;
};

const addAction = (event) => {
  const box = el("div", "action" + (event.type === "tool/result" && event.isError ? " error" : ""));
  const label =
    event.type === "tool/call"
      ? `> ${event.name} ${JSON.stringify(event.args).slice(0, 160)}`
      : event.type === "tool/result"
        ? `< ${event.name} ${event.isError ? "(error)" : ""}`
        : event.type;
  box.append(el("div", "", label));
  if (event.type === "tool/result") {
    box.append(el("pre", "", event.output.slice(0, 600)));
    if (event.imagePath) {
      const img = el("img");
      img.src = "/api/bots/" + encodeURIComponent(botId) + "/image?path=" + encodeURIComponent(event.imagePath);
      live.replaceChildren(img);
    }
  }
  actions.prepend(box);
  while (actions.children.length > 60) actions.lastChild.remove();
};

const renderApproval = (pending) => {
  const box = el("div", "approval");
  box.dataset.callId = pending.callId;
  box.append(el("div", "", `${pending.name} (${pending.risk}): ${pending.reason}`));
  const row = el("div", "row");
  for (const [label, decision, scope] of [
    ["Allow once", "allow", "once"],
    ["Allow session", "allow", "session"],
    ["Always", "allow", "always"],
    ["Deny", "deny", "once"],
  ]) {
    const button = el("button", "", label);
    button.onclick = async () => {
      button.disabled = true;
      try {
        await post(`/api/bots/${encodeURIComponent(botId)}/approve`, { callId: pending.callId, decision, scope });
        box.remove();
      } catch (error) {
        status.textContent = error.message;
      }
    };
    row.append(button);
  }
  box.append(row);
  approvals.append(box);
};

const onEvent = (event) => {
  if (event.seq <= afterSeq) return;
  afterSeq = event.seq;
  if (event.type === "user/message") addMessage("human", event.text);
  if (event.type === "assistant/message") addMessage("assistant", event.text);
  if (event.type === "tool/call") addAction(event);
  if (event.type === "tool/result") addAction(event);
  if (event.type === "approval/requested") {
    renderApproval({ callId: event.callId, name: event.name, reason: event.reason, risk: event.risk });
  }
  if (event.type === "approval/resolved") {
    const box = approvals.querySelector(`[data-call-id="${event.callId}"]`);
    if (box) box.remove();
  }
  if (event.type === "turn/started") {
    status.textContent = "working";
    stop.disabled = false;
  }
  if (event.type === "turn/ended") {
    status.textContent = event.reason === "done" ? "idle" : event.reason;
    stop.disabled = true;
  }
  if (event.type === "control/taken") {
    status.textContent = "person has control";
    release.disabled = false;
  }
  if (event.type === "control/released") {
    status.textContent = "idle";
    release.disabled = true;
  }
  if (event.type === "session/error") addMessage("assistant", "Error: " + event.message);
};

const loadMemory = async () => {
  const response = await fetch(`/api/bots/${encodeURIComponent(botId)}/memory`);
  const data = await response.json();
  memoryList.replaceChildren(...data.notes.map((note) => el("li", "", note)));
};

const connect = async () => {
  botId = botInput.value.trim() || "demo";
  chat.replaceChildren();
  actions.replaceChildren();
  approvals.replaceChildren();
  afterSeq = 0;
  if (source) source.close();
  const state = await fetch(`/api/bots/${encodeURIComponent(botId)}/state`).then((response) => response.json());
  for (const message of state.messages) addMessage(message.role, message.text);
  for (const pending of state.pendingApprovals) renderApproval(pending);
  afterSeq = state.lastSeq;
  source = new EventSource(`/api/bots/${encodeURIComponent(botId)}/events?after_seq=${afterSeq}`);
  source.onmessage = (message) => onEvent(JSON.parse(message.data));
  for (const type of [
    "user/message",
    "assistant/message",
    "tool/call",
    "tool/result",
    "approval/requested",
    "approval/resolved",
    "turn/started",
    "turn/ended",
    "control/taken",
    "control/released",
    "session/error",
  ]) {
    source.addEventListener(type, (message) => onEvent(JSON.parse(message.data)));
  }
  await loadMemory();
  send.disabled = false;
  connected = true;
  status.textContent = "connected";
};

$("connect").onclick = () => connect().catch((error) => (status.textContent = error.message));

$("composer").onsubmit = async (event) => {
  event.preventDefault();
  const prompt = $("prompt").value.trim();
  if (!prompt || !connected) return;
  $("prompt").value = "";
  try {
    await post(`/api/bots/${encodeURIComponent(botId)}/run`, { prompt });
  } catch (error) {
    status.textContent = error.message;
  }
};

stop.onclick = () => post(`/api/bots/${encodeURIComponent(botId)}/stop`).catch((error) => (status.textContent = error.message));

let heartbeat = null;
let leaseId = null;
take.onclick = async () => {
  const holder = "person";
  const result = await post(`/api/bots/${encodeURIComponent(botId)}/control/take`, { holder });
  leaseId = result.leaseId ?? null;
  release.disabled = leaseId === null;
  if (leaseId !== null) {
    heartbeat = setInterval(() => {
      post(`/api/bots/${encodeURIComponent(botId)}/control/heartbeat`, { leaseId }).catch(() => undefined);
    }, 15000);
  }
};

release.onclick = async () => {
  if (leaseId === null) return;
  await post(`/api/bots/${encodeURIComponent(botId)}/control/release`, { leaseId });
  release.disabled = true;
  leaseId = null;
  if (heartbeat) clearInterval(heartbeat);
  heartbeat = null;
};

$("memory-form").onsubmit = async (event) => {
  event.preventDefault();
  const text = $("memory-text").value.trim();
  if (!text) return;
  $("memory-text").value = "";
  await post(`/api/bots/${encodeURIComponent(botId)}/memory`, { text });
  await loadMemory();
};
