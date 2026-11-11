const SETTINGS_PATH = "/rest/v1/search_engine_settings";

export function prepareEngineList(items) {
  if (!Array.isArray(items) || items.length < 1 || items.length > 99) throw new Error("请保留 1 到 99 个搜索引擎。");
  const ids = new Set();
  const result = items.map((item, index) => {
    const id = String(item?.id || "").trim();
    const label = String(item?.label || "").trim();
    const placeholder = String(item?.placeholder || "").trim();
    const urlTemplate = String(item?.urlTemplate || "").trim();
    if (item?.hidden !== undefined && typeof item.hidden !== "boolean") throw new Error("搜索引擎的显示状态无效，请刷新后重试。");
    if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(id) || ids.has(id)) throw new Error("搜索引擎 ID 无效或重复，请刷新后重试。");
    if (!label || label.length > 60) throw new Error("请输入不超过 60 个字的名称。");
    if (!placeholder || placeholder.length > 200) throw new Error("请输入不超过 200 个字的搜索提示词。");
    if (!urlTemplate.includes("{query}") || urlTemplate.length > 2000) throw new Error("搜索链接必须包含 {query}，且不能超过 2000 个字符。");
    try {
      const url = new URL(urlTemplate.replace(/{query}/g, "test"));
      if (!["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password) throw new Error();
    } catch { throw new Error("搜索链接必须是有效的 http 或 https 地址，且包含 {query}。"); }
    ids.add(id);
    return { id, label, priority: index + 1, placeholder, urlTemplate, hidden: item.hidden === true };
  });
  if (!result.some((item) => !item.hidden)) throw new Error("首页至少需要显示一个搜索引擎。");
  return result;
}

export function createSearchEnginesManager({ root, request, toast }) {
  root.innerHTML = `
    <div class="layout search-engine-layout">
      <article class="panel card">
        <div><p class="eyebrow">EDIT SEARCH ENGINE</p><h2 data-engine-role="form-title">添加搜索引擎</h2></div>
        <form class="form" data-engine-role="form" autocomplete="off">
          <label>名称<input data-engine-field="label" maxlength="60" required placeholder="例如：元宝搜索"></label>
          <label>搜索链接模板<input data-engine-field="urlTemplate" maxlength="2000" required placeholder="https://example.com/search?q={query}"></label>
          <p class="muted search-engine-help">用 <code>{query}</code> 代表搜索关键词。</p>
          <label>搜索框提示词<input data-engine-field="placeholder" maxlength="200" required placeholder="例如：用元宝搜索网页和资料"></label>
          <div class="actions">
            <button class="button primary" type="submit" data-engine-action="stage">添加到列表</button>
            <button class="button" type="button" data-engine-action="cancel">清空</button>
          </div>
        </form>
      </article>
      <article class="panel card">
        <div class="search-engine-heading"><div><p class="eyebrow">SEARCH ENGINES</p><h2>首页搜索引擎</h2></div>
          <button class="button" type="button" data-engine-action="reload">刷新</button></div>
        <p class="muted">按列表顺序显示，隐藏的项目仍保留在后台。修改后请保存。</p>
        <div class="search-engine-list" data-engine-role="list"></div>
        <div class="actions"><button class="button primary" type="button" data-engine-action="save">保存修改</button></div>
        <p class="status" data-engine-role="status" role="status" aria-live="polite"></p>
      </article>
    </div>`;

  const byRole = (role) => root.querySelector(`[data-engine-role="${role}"]`);
  const fields = Object.fromEntries([...root.querySelectorAll("[data-engine-field]")].map((input) => [input.dataset.engineField, input]));
  const form = byRole("form");
  let entries = [];
  let baseline = "";
  let revision = null;
  let editingId = "";
  let formBaseline = "";
  let loaded = false;
  let busy = false;
  let generation = 0;

  function readFields() {
    return Object.fromEntries(Object.entries(fields).map(([key, input]) => [key, input.value.trim()]));
  }
  function formDirty() { return JSON.stringify(readFields()) !== formBaseline; }
  function listDirty() { return JSON.stringify(entries) !== baseline; }
  function isDirty() { return loaded && (listDirty() || formDirty()); }
  function setStatus(message, error = false) {
    byRole("status").textContent = message;
    byRole("status").dataset.error = String(error);
  }
  function resetForm() {
    form.reset();
    editingId = "";
    formBaseline = JSON.stringify(readFields());
    byRole("form-title").textContent = "添加搜索引擎";
    root.querySelector('[data-engine-action="stage"]').textContent = "添加到列表";
    root.querySelector('[data-engine-action="cancel"]').textContent = "清空";
  }
  function render() {
    byRole("list").innerHTML = entries.map((engine, index) => `
      <div class="search-engine-row${engine.hidden ? " is-hidden" : ""}">
        <div class="search-engine-details"><strong>${index + 1}. ${escapeHtml(engine.label)}${engine.hidden ? ' <span class="search-engine-badge">已隐藏</span>' : ""}</strong><span>${escapeHtml(engine.urlTemplate)}</span></div>
        <div class="actions search-engine-actions">
          <button class="button" type="button" data-engine-action="up" data-engine-index="${index}" aria-label="上移 ${escapeHtml(engine.label)}" ${index === 0 ? "disabled" : ""}>上移</button>
          <button class="button" type="button" data-engine-action="down" data-engine-index="${index}" aria-label="下移 ${escapeHtml(engine.label)}" ${index === entries.length - 1 ? "disabled" : ""}>下移</button>
          <button class="button" type="button" data-engine-action="toggle" data-engine-index="${index}" aria-label="${engine.hidden ? "显示" : "隐藏"} ${escapeHtml(engine.label)}">${engine.hidden ? "显示" : "隐藏"}</button>
          <button class="button" type="button" data-engine-action="edit" data-engine-index="${index}">编辑</button>
          <button class="button danger" type="button" data-engine-action="delete" data-engine-index="${index}">删除</button>
        </div>
      </div>`).join("") || '<p class="muted">尚未加载搜索引擎。</p>';
    updateControls();
  }
  function updateControls() {
    root.querySelectorAll("input, button").forEach((node) => {
      if (node.dataset.engineAction === "reload") node.disabled = busy;
      else if (node.dataset.engineAction === "up") node.disabled = busy || !loaded || Number(node.dataset.engineIndex) === 0;
      else if (node.dataset.engineAction === "down") node.disabled = busy || !loaded || Number(node.dataset.engineIndex) === entries.length - 1;
      else if (node.dataset.engineAction === "save") node.disabled = busy || !loaded || !isDirty();
      else node.disabled = busy || !loaded;
    });
  }
  function canLeave() {
    if (busy) { toast("正在处理搜索引擎，请稍等。", "busy"); return false; }
    return !isDirty() || window.confirm("搜索引擎有未保存的修改，确定放弃吗？");
  }
  function stageForm() {
    const values = readFields();
    const id = editingId || `engine-${crypto.randomUUID()}`;
    const item = { id, ...values };
    const next = [...entries];
    if (editingId) {
      const index = next.findIndex((engine) => engine.id === editingId);
      if (index < 0) throw new Error("该搜索引擎已不在列表中，请重新选择。");
      next[index] = { ...next[index], ...item };
    } else next.push(item);
    entries = prepareEngineList(next);
    resetForm();
    render();
    setStatus("已更新列表，请点击“保存修改”应用到首页。");
  }
  async function run(task) {
    if (busy) return;
    busy = true;
    const started = generation;
    updateControls();
    try { await task(started); }
    catch (error) {
      if (started !== generation) return;
      const message = error?.message || "操作失败，请稍后重试。";
      setStatus(message, true);
      toast(message, "error");
    } finally {
      if (started === generation) { busy = false; updateControls(); }
    }
  }
  async function load(started) {
    setStatus("正在加载搜索引擎…");
    const rows = await request(`${SETTINGS_PATH}?id=eq.main&select=engines,revision`, { auth: false });
    if (started !== generation) return;
    if (!Array.isArray(rows) || rows.length !== 1 || !Number.isSafeInteger(rows[0].revision) || rows[0].revision < 1 || !Array.isArray(rows[0].engines)) {
      throw new Error("搜索引擎设置尚未初始化或数据格式无效。");
    }
    const priorities = rows[0].engines.map((engine) => engine?.priority);
    if (priorities.some((priority) => !Number.isInteger(priority) || priority < 1 || priority > 99) || new Set(priorities).size !== priorities.length) {
      throw new Error("搜索引擎排序数据无效，请检查数据库设置。");
    }
    const sorted = [...rows[0].engines].sort((a, b) => a.priority - b.priority);
    entries = prepareEngineList(sorted);
    revision = rows[0].revision;
    baseline = JSON.stringify(entries);
    loaded = true;
    resetForm();
    render();
    setStatus("已加载首页搜索引擎。");
  }
  async function save(started) {
    if (formDirty()) stageForm();
    const next = prepareEngineList(entries);
    if (!listDirty()) { setStatus("没有需要保存的修改。"); return; }
    setStatus("正在保存…");
    const rows = await request(`${SETTINGS_PATH}?id=eq.main&revision=eq.${revision}&select=engines,revision`, {
      method: "PATCH", auth: true, headers: { Prefer: "return=representation" },
      body: JSON.stringify({ engines: next, revision: revision + 1 }),
    });
    if (started !== generation) return;
    if (!Array.isArray(rows) || rows.length !== 1 || rows[0].revision !== revision + 1) {
      throw new Error("保存失败：设置可能已被其他管理员修改，或当前账号没有权限。当前修改仍保留，请复制后刷新重试。");
    }
    entries = prepareEngineList(rows[0].engines);
    revision = rows[0].revision;
    baseline = JSON.stringify(entries);
    render();
    setStatus("已保存，首页刷新后即可看到更新。");
    toast("搜索引擎设置已保存。");
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!loaded || busy) return;
    try { stageForm(); } catch (error) { setStatus(error.message, true); }
  });
  root.addEventListener("input", updateControls);
  root.addEventListener("click", (event) => {
    const button = event.target.closest("[data-engine-action]");
    if (!button || busy || button.disabled) return;
    const action = button.dataset.engineAction;
    const index = Number(button.dataset.engineIndex);
    if (action === "reload") { if (canLeave()) run(load); return; }
    if (action === "save") { run(save); return; }
    if (action === "cancel") { if (!formDirty() || window.confirm("放弃当前表单中的修改吗？")) { resetForm(); updateControls(); } return; }
    if (!Number.isInteger(index) || !entries[index]) return;
    if (action === "edit") {
      if (formDirty() && !window.confirm("放弃当前表单中的修改吗？")) return;
      editingId = entries[index].id;
      for (const [key, input] of Object.entries(fields)) input.value = entries[index][key];
      formBaseline = JSON.stringify(readFields());
      byRole("form-title").textContent = "编辑搜索引擎";
      root.querySelector('[data-engine-action="stage"]').textContent = "更新列表";
      root.querySelector('[data-engine-action="cancel"]').textContent = "取消编辑";
      fields.label.focus();
      updateControls();
      return;
    }
    if (action === "delete") {
      if (entries.length === 1) { setStatus("请至少保留一个搜索引擎。", true); return; }
      if (!entries[index].hidden && entries.filter((engine) => !engine.hidden).length === 1) { setStatus("首页至少需要显示一个搜索引擎。", true); return; }
      if (!window.confirm(`确定从列表删除“${entries[index].label}”吗？`)) return;
      if (editingId === entries[index].id) resetForm();
      entries.splice(index, 1);
    } else if (action === "up" || action === "down") {
      const other = index + (action === "up" ? -1 : 1);
      [entries[index], entries[other]] = [entries[other], entries[index]];
    } else if (action === "toggle") {
      if (!entries[index].hidden && entries.filter((engine) => !engine.hidden).length === 1) { setStatus("首页至少需要显示一个搜索引擎。", true); return; }
      entries[index] = { ...entries[index], hidden: !entries[index].hidden };
    } else return;
    entries = prepareEngineList(entries);
    render();
    setStatus("已更新列表，请点击“保存修改”应用到首页。");
  });
  window.addEventListener("beforeunload", (event) => {
    if (!isDirty() && !busy) return;
    event.preventDefault();
    event.returnValue = "";
  });
  function reset() {
    generation += 1;
    entries = [];
    baseline = "";
    revision = null;
    loaded = false;
    busy = false;
    resetForm();
    setStatus("");
    render();
  }
  reset();
  return { reset, canLeave, activate: () => { if (!loaded && !busy) run(load); } };
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}
