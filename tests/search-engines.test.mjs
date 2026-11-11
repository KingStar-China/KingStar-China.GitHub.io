import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { searchEngines } from "../src/data/search-engines.js";
import { normalizeSearchEngines, buildSearchUrl, getVisibleSearchEngines, selectSearchEngine } from "../src/lib/search-engines.js";
import { createSearchEnginesManager, prepareEngineList } from "../public/admin/search-engines.js";

test("默认数据、数据库初始列表和元宝搜索地址一致", async () => {
  const sql = await readFile(new URL("../supabase/search_engine_settings.sql", import.meta.url), "utf8");
  const match = sql.match(/\$engines\$\s*([\s\S]*?)\s*\$engines\$/);
  assert.ok(match);
  assert.deepEqual(JSON.parse(match[1]), searchEngines);
  assert.equal(searchEngines[0].id, "yuanbao");
  const url = new URL(buildSearchUrl(searchEngines[0], "中文 & Codex"));
  assert.equal(url.origin + url.pathname, "https://so.qq.com/isearch");
  assert.equal(url.searchParams.get("query"), "中文 & Codex");
  assert.equal(url.searchParams.get("quick"), "1");
});

test("首页拒绝不完整、重复或不安全的远端列表并按优先级排序", () => {
  const entries = structuredClone(searchEngines);
  assert.deepEqual(normalizeSearchEngines([...entries].reverse()), entries.map((entry) => ({ ...entry, hidden: false })));
  assert.equal(normalizeSearchEngines([]), null);
  assert.equal(normalizeSearchEngines([{ ...entries[0], urlTemplate: "javascript:alert({query})" }]), null);
  assert.equal(normalizeSearchEngines([{ ...entries[0], urlTemplate: "https://user:secret@example.com/?q={query}" }]), null);
  assert.equal(normalizeSearchEngines([{ ...entries[0], urlTemplate: "https://example.com/" }]), null);
  assert.equal(normalizeSearchEngines([entries[0], { ...entries[1], id: entries[0].id }]), null);
  assert.equal(normalizeSearchEngines([entries[0], { ...entries[1], priority: entries[0].priority }]), null);
  assert.equal(normalizeSearchEngines([{ ...entries[0], hidden: "false" }]), null);
  assert.equal(normalizeSearchEngines(entries.map((entry) => ({ ...entry, hidden: true }))), null);
});

test("隐藏的引擎不会显示或被选中，恢复显示后仍保留原有排序", () => {
  const entries = structuredClone(searchEngines);
  entries[1].hidden = true;
  const normalized = normalizeSearchEngines(entries);
  assert.equal(normalized[1].id, entries[1].id);
  assert.equal(normalized[1].hidden, true);
  assert.equal(getVisibleSearchEngines(normalized).some((engine) => engine.id === entries[1].id), false);
  assert.equal(selectSearchEngine(normalized, entries[1].id).id, entries[0].id);
  assert.equal(selectSearchEngine(normalized, entries[2].id).id, entries[2].id);
  normalized[1].hidden = false;
  assert.equal(getVisibleSearchEngines(normalized)[1].id, entries[1].id);
});

test("后台重新排序并校验项目，不允许删除最后一个或保存无效模板", () => {
  const entries = structuredClone(searchEngines);
  const next = prepareEngineList([entries[2], entries[0], { ...entries[1], label: "新名称" }]);
  assert.deepEqual(next.map((entry) => [entry.label, entry.priority]), [["百度", 1], ["元宝搜索", 2], ["新名称", 3]]);
  assert.equal(entries[0].priority, 1);
  assert.throws(() => prepareEngineList([]), /1 到 99/);
  assert.throws(() => prepareEngineList([{ ...entries[0], urlTemplate: "https://example.com/" }]), /\{query\}/);
  assert.throws(() => prepareEngineList([entries[0], entries[0]]), /重复/);
  assert.throws(() => prepareEngineList([{ ...entries[0], hidden: true }]), /至少需要显示一个/);
});

// The admin's event handlers run against a small DOM double; no remote records are changed.
test("后台添加、移动、编辑、删除并保存；版本冲突时保留草稿", async () => {
  const previousWindow = globalThis.window;
  const listeners = {};
  globalThis.window = { confirm: () => true, addEventListener() {} };
  const roles = Object.fromEntries(["form-title", "form", "list", "status"].map((name) => [name, { textContent: "", innerHTML: "", dataset: {} }]));
  const fields = Object.fromEntries(["label", "placeholder", "urlTemplate"].map((name) => [name, { dataset: { engineField: name }, value: "", focus() {} }]));
  const buttons = Object.fromEntries(["stage", "cancel", "reload", "save"].map((name) => [name, { dataset: { engineAction: name }, disabled: false, textContent: "" }]));
  roles.form.addEventListener = (name, handler) => { listeners[`form:${name}`] = handler; };
  roles.form.reset = () => { for (const field of Object.values(fields)) field.value = ""; };
  const root = {
    innerHTML: "",
    querySelector(selector) {
      const role = selector.match(/data-engine-role="([^"]+)/)?.[1];
      const action = selector.match(/data-engine-action="([^"]+)/)?.[1];
      return role ? roles[role] : buttons[action];
    },
    querySelectorAll(selector) { return selector === "[data-engine-field]" ? Object.values(fields) : [...Object.values(fields), ...Object.values(buttons)]; },
    addEventListener(name, handler) { listeners[name] = handler; },
  };
  let serverEntries = structuredClone(searchEngines);
  let serverRevision = 1;
  let conflict = false;
  const request = async (path, options) => {
    if (options.method === "PATCH") {
      if (conflict) return [];
      assert.match(path, new RegExp(`revision=eq\\.${serverRevision}`));
      const body = JSON.parse(options.body);
      serverEntries = structuredClone(body.engines);
      serverRevision = body.revision;
    }
    return [{ engines: structuredClone(serverEntries), revision: serverRevision }];
  };
  const click = (action, index) => listeners.click({ target: { closest: () => index === undefined ? buttons[action] : { dataset: { engineAction: action, engineIndex: String(index) }, disabled: false } } });
  const input = (values) => { for (const [key, value] of Object.entries(values)) fields[key].value = value; listeners.input(); };
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve)); };
  try {
    const manager = createSearchEnginesManager({ root, request, toast() {} });
    manager.activate();
    await settle();
    input({ label: "测试搜索", placeholder: "测试提示", urlTemplate: "https://example.com/?q={query}" });
    listeners["form:submit"]({ preventDefault() {} });
    assert.match(roles.list.innerHTML, /测试搜索/);
    click("up", 8);
    click("toggle", 7);
    assert.match(roles.list.innerHTML, /已隐藏/);
    click("edit", 7);
    input({ label: "修改后的搜索" });
    listeners["form:submit"]({ preventDefault() {} });
    click("delete", 8);
    click("save");
    await settle();
    assert.equal(serverEntries[7].label, "修改后的搜索");
    assert.equal(serverEntries[7].hidden, true, "编辑已隐藏的引擎不能恢复显示");
    assert.equal(serverEntries.length, 8);
    assert.equal(serverRevision, 2);
    assert.match(roles.status.textContent, /已保存/);
    click("toggle", 7);
    click("save");
    await settle();
    assert.equal(serverEntries[7].hidden, false);
    assert.equal(serverRevision, 3);
    for (let index = 1; index < 8; index++) click("toggle", index);
    click("toggle", 0);
    assert.match(roles.status.textContent, /至少需要显示一个/);
    click("delete", 0);
    assert.match(roles.status.textContent, /至少需要显示一个/);
    for (let index = 1; index < 8; index++) click("toggle", index);
    click("up", 1);
    conflict = true;
    click("save");
    await settle();
    assert.match(roles.status.textContent, /其他管理员修改/);
    assert.match(roles.list.innerHTML, /1\. 搜狗/);
    assert.equal(buttons.save.disabled, false);
  } finally { globalThis.window = previousWindow; }
});
