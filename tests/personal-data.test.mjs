import test from "node:test";
import assert from "node:assert/strict";
import {
  createPersonalDataSnapshot,
  loadPersonalDataAccount,
  mergePersonalData,
  persistPersonalDataAccount,
  switchPersonalDataAccount,
} from "../src/features/personal-data.js";
import { getUserSiteGroups, renderUserPage, renderUserSiteModal } from "../src/pages/user.js";

test("个人数据快照会在站点索引可用后保留最近访问", () => {
  const validSiteIds = new Set(["default-site", "remote-user-site"]);
  const state = {
    favorites: new Set(["remote-user-site", "missing-site"]),
    recent: ["remote-user-site", "default-site", "missing-site"],
    workbenchNote: "",
    workbenchTodos: [],
  };

  const snapshot = createPersonalDataSnapshot(state, validSiteIds, 20);

  assert.deepEqual(snapshot.favorites, ["remote-user-site"]);
  assert.deepEqual(snapshot.recent, ["remote-user-site", "default-site"]);
});

test("合并个人数据时本机最近访问优先于云端旧顺序", () => {
  const validSiteIds = new Set(["new-site", "old-site"]);
  const merged = mergePersonalData(
    {
      favorites: [],
      recent: ["new-site"],
      workbenchNote: "",
      workbenchTodos: [],
    },
    {
      favorites: [],
      recent: ["old-site", "new-site"],
      workbenchNote: "",
      workbenchTodos: [],
    },
    validSiteIds,
    20,
  );

  assert.deepEqual(merged.recent, ["new-site", "old-site"]);
});

test("切换账号会保存原账号数据并恢复目标账号缓存", () => {
  const storage = createStorage();
  const ownerKey = "personal.owner";
  const cacheKeyPrefix = "personal.account.";
  const accountA = {
    favorites: ["site-a"],
    recent: ["site-a"],
    workbenchNote: "A 的便签",
    workbenchTodos: [],
  };
  const accountB = {
    favorites: ["site-b"],
    recent: ["site-b"],
    workbenchNote: "B 的便签",
    workbenchTodos: [],
  };
  storage.setItem(ownerKey, "user-a");
  persistPersonalDataAccount(storage, cacheKeyPrefix, "user-b", accountB);

  const result = switchPersonalDataAccount(storage, {
    ownerKey,
    cacheKeyPrefix,
    userId: "user-b",
    currentSnapshot: accountA,
  });

  assert.equal(result.changed, true);
  assert.deepEqual(result.snapshot, accountB);
  assert.deepEqual(loadPersonalDataAccount(storage, cacheKeyPrefix, "user-a"), accountA);
  assert.equal(storage.getItem(ownerKey), "user-b");
});

test("首次绑定账号会保留当前匿名本地数据", () => {
  const storage = createStorage();
  const result = switchPersonalDataAccount(storage, {
    ownerKey: "personal.owner",
    cacheKeyPrefix: "personal.account.",
    userId: "user-a",
    currentSnapshot: { favorites: ["local-site"] },
  });

  assert.equal(result.changed, false);
  assert.equal(result.snapshot, null);
  assert.equal(storage.getItem("personal.owner"), "user-a");
});

test("已登录用户页默认只展示个人站点管理内容", () => {
  const markup = renderTestUserPage();

  assert.match(markup, /我的站点/);
  assert.match(markup, /用户站点一/);
  assert.match(markup, /data-action="open-add-user-site"/);
  assert.match(markup, /data-action="open-user-settings"/);
  assert.match(markup, /name="user-site-filter"/);
  assert.match(markup, /data-lpignore="true"/);
  assert.doesNotMatch(markup, /当前密码/);
  assert.doesNotMatch(markup, /data-user-site-field="url"/);
  assert.doesNotMatch(markup, /公共站点一/);
});

test("管理员的用户页面显示公共和私密网站，普通用户仅显示私密网站", () => {
  const admin = renderTestUserPage({ sync: { isAdmin: true } });
  assert.match(admin, /网站管理/);
  assert.match(admin, /用户站点一/);
  assert.match(admin, /公共站点一/);
  const regular = renderTestUserPage({ sync: { isAdmin: false } });
  assert.match(regular, /用户站点一/);
  assert.doesNotMatch(regular, /公共站点一/);
});

test("只有管理员能选择网站可见范围，新增默认私密，编辑公共网站保留公共选项", () => {
  const adminNew = renderTestUserPage({ sync: { isAdmin: true }, userSiteModalOpen: true });
  assert.match(adminNew, /value="private" checked/);
  assert.match(adminNew, /value="public"/);
  const adminEdit = renderTestUserPage({ sync: { isAdmin: true }, userSiteModalOpen: true, userSiteEditingId: "public-site-1", userSiteDraft: { name: "公共站点一", url: "https://example.org", icon: "", category: "工具", tags: "", aliases: "", description: "", visibility: "public" } });
  assert.match(adminEdit, /value="public" checked/);
  const regular = renderTestUserPage({ sync: { isAdmin: false }, userSiteModalOpen: true });
  assert.doesNotMatch(regular, /data-user-site-field="visibility"/);
});

test("登录路由显示账号表单并使用独立的自动填充字段", () => {
  const markup = renderTestUserPage({
    section: "login",
    sync: {
      signedIn: false,
    },
  });

  assert.match(markup, /登录到少昊导航/);
  assert.match(markup, /name="username"/);
  assert.match(markup, /autocomplete="username"/);
  assert.match(markup, /name="current-password"/);
});

test("用户后台恢复会话时不会渲染登录账号输入框", () => {
  const markup = renderTestUserPage({
    section: "user",
    sync: {
      signedIn: false,
    },
  });

  assert.match(markup, /正在恢复登录状态/);
  assert.doesNotMatch(markup, /data-role="sync-email"/);
  assert.doesNotMatch(markup, /data-role="sync-password"/);
});

test("添加网站按钮对应独立网站表单弹窗", () => {
  const markup = renderTestUserPage({
    userSiteModalOpen: true,
  });

  assert.match(markup, /aria-labelledby="user-site-form-title"/);
  assert.match(markup, /id="user-site-form-title">添加网站/);
  assert.match(markup, /data-user-site-field="url"/);
  assert.match(markup, /data-action="add-user-site"/);
});

test("导航页可以复用网站编辑弹窗而不依赖用户页容器", () => {
  const state = {
    sync: { busy: false, message: "正在编辑自定义站点" },
    userSites: [{ category: "外网", tags: ["节点"] }],
    userSiteEditingId: "user-site-1",
    userSiteDraft: {
      name: "FreeSocks",
      url: "https://freesocks.org/",
      icon: "https://freesocks.org/favicon.svg",
      category: "外网",
      tags: "节点",
      aliases: "freesocks.org",
      description: "免费节点",
    },
  };

  const markup = renderUserSiteModal({
    state,
    escapeHTML: (value) => String(value),
    categoryOrder: ["外网"],
    allSites: state.userSites,
  });

  assert.match(markup, /id="user-site-form-title">编辑网站/);
  assert.match(markup, /value="https:\/\/freesocks.org\/favicon\.svg"/);
  assert.match(markup, /data-action="cancel-edit-user-site"/);
});

test("账户设置只在设置弹窗中显示同步和密码操作", () => {
  const markup = renderTestUserPage({
    userSettingsOpen: true,
  });

  assert.match(markup, /id="user-settings-title">账户设置/);
  assert.match(markup, /data-action="sync-now"/);
  assert.match(markup, /data-role="sync-current-password"/);
  assert.match(markup, /data-action="sync-sign-out"/);
});

test("用户后台每个分类只预览四个网站，搜索仍可找到预览外的网站", () => {
  const userSites = [
    ...Array.from({ length: 5 }, (_, index) => ({ id: `tool-${index + 1}`, name: `工具网站${index + 1}`, url: "https://example.com/", category: "工具", tags: [], aliases: [], source: "user" })),
    ...Array.from({ length: 4 }, (_, index) => ({ id: `study-${index + 1}`, name: `学习网站${index + 1}`, url: "https://example.com/", category: "学习", tags: [], aliases: [], source: "user" })),
  ];
  const markup = renderTestUserPage({ userSites });
  assert.match(markup, /匹配 9 \/ 9/);
  assert.match(markup, /data-site-id="tool-4"/);
  assert.doesNotMatch(markup, /data-site-id="tool-5"/);
  assert.match(markup, /data-site-id="study-4"/);
  assert.equal((markup.match(/data-action="open-category-modal"/g) || []).length, 1);

  const filtered = renderTestUserPage({ userSites, userSiteQuery: "工具网站5" });
  assert.match(filtered, /data-site-id="tool-5"/);
  assert.doesNotMatch(filtered, /data-action="open-category-modal"/);
  assert.deepEqual(getUserSiteGroups({ userSiteQuery: "工具网站5", userSiteCategory: "all" }, userSites).map((group) => [group.title, group.sites.map((site) => site.id)]), [["工具", ["tool-5"]]]);
});

test("普通用户筛选私密网站时，分类颜色仍考虑同分类的公共网站", () => {
  const privateSite = { id: "private", name: "私密网站", url: "https://private.example/", category: "外网", tags: [], aliases: [], source: "user" };
  const publicSite = { id: "public", name: "公共网站", url: "https://public.example/", category: "外网", tags: [], aliases: [], source: "public" };
  const state = { userSites: [privateSite], userSiteQuery: "私密网站" };
  const mixed = renderTestUserPage(state, [privateSite, publicSite]);
  assert.match(mixed, /<h2>外网<\/h2>/);
  assert.doesNotMatch(mixed, /data-site-id="public"/);
  const privateOnly = renderTestUserPage(state, [privateSite]);
  assert.match(privateOnly, /<h2 class="category-title--private" title="仅包含私密网站">外网<\/h2>/);
});

test("网站置顶只调整所属分类，分类置顶独立调整分类顺序", () => {
  const sites = [
    { id: "a1", name: "A 一", url: "https://a.example/", category: "A", tags: [], aliases: [], source: "public" },
    { id: "a2", name: "A 二", url: "https://a2.example/", category: "A", tags: [], aliases: [], source: "user" },
    { id: "b1", name: "B 一", url: "https://b.example/", category: "B", tags: [], aliases: [], source: "public" },
  ];
  const state = { userSiteQuery: "", userSiteCategory: "all", sitePinOrder: ["public:b1", "private:a2"], categoryPinOrder: [] };
  let groups = getUserSiteGroups(state, sites);
  assert.deepEqual(groups.map((group) => group.title), ["A", "B"]);
  assert.deepEqual(groups[0].sites.map((site) => site.id), ["a2", "a1"]);
  groups = getUserSiteGroups({ ...state, categoryPinOrder: ["B"] }, sites);
  assert.deepEqual(groups.map((group) => group.title), ["B", "A"]);
});

function renderTestUserPage(stateOverrides = {}, allSitesOverride) {
  const userSite = {
    id: "user-site-1",
    name: "用户站点一",
    url: "https://example.com",
    category: "工具",
    tags: ["自定义"],
    aliases: [],
    description: "测试站点",
    source: "user",
  };
  const sync = {
    signedIn: true,
    enabled: true,
    busy: false,
    authMode: "",
    userEmail: "user@example.com",
    email: "user@example.com",
    message: "同步可用",
    currentPassword: "",
    newPassword: "",
    confirmPassword: "",
    ...stateOverrides.sync,
  };
  const state = {
    section: "user",
    sync,
    userSites: [userSite],
    userSiteQuery: "",
    userSiteCategory: "all",
    userSiteEditingId: "",
    userSiteModalOpen: false,
    userSettingsOpen: false,
    userSiteDraft: {
      name: "",
      url: "",
      icon: "",
      category: "",
      tags: "",
      aliases: "",
      description: "",
    },
    ...stateOverrides,
    sync,
  };

  return renderUserPage({
    state,
    escapeHTML: (value) => String(value),
    getHost: (url) => new URL(url).host,
    renderSiteCard: (site) => `<article data-site-id="${site.id}">${site.name}</article>`,
    categoryOrder: ["工具"],
    allSites: allSitesOverride || [userSite, { id: "public-site-1", name: "公共站点一", url: "https://example.org", category: "工具", tags: [], aliases: [], description: "", source: "public" }],
  });
}

function createStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) || null,
    setItem: (key, value) => values.set(key, String(value)),
  };
}
