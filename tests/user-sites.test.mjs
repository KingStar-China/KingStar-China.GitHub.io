import test from "node:test";
import assert from "node:assert/strict";
import { getCategoryVisibilityCandidates, isPrivateOnlyCategory, mergeSitesBySubmittedAt, normalizeRemoteUserSite, normalizeUserSiteDraft, preserveUnchangedSiteFields } from "../src/features/user-sites.js";
import { getOrderPriorities, getSitePriorityKey, mergeOrderPins, normalizeOrderPins, sortByPriority } from "../src/features/site-order.js";

test("置顶只是移到最前，后置顶的排第一，之前的顺延", () => {
  const sites = [{ id: "a", source: "public" }, { id: "b", source: "public" }, { id: "c", source: "user" }, { id: "d", source: "user" }];
  const pin = (key, time) => ({ scope: "global", owner_id: null, item_type: "site", item_key: key, pinned_at: `2026-01-01T00:00:00.${time}+00:00` });
  let pins = mergeOrderPins([], [pin("a", "100001"), pin("b", "100002")]);
  assert.deepEqual(sortByPriority(sites, getOrderPriorities(pins, []).sites, getSitePriorityKey).map((site) => site.id), ["b", "a", "c", "d"]);
  pins = mergeOrderPins(pins, [pin("a", "100003")]);
  assert.deepEqual(sortByPriority(sites, getOrderPriorities(pins, []).sites, getSitePriorityKey).map((site) => site.id), ["a", "b", "c", "d"]);
});

test("公共与本人私密置顶按时间合并，忽略其他账号和无效数据", () => {
  const global = [{ scope: "global", owner_id: null, item_type: "category", item_key: "公共", pinned_at: "2026-01-01T00:00:00.100000Z" }];
  const personal = [
    { scope: "personal", owner_id: "me", item_type: "category", item_key: "私密", pinned_at: "2026-01-01T00:00:00.200000Z" },
    { scope: "personal", owner_id: "other", item_type: "site", item_key: "secret", pinned_at: "2026-01-01T00:00:00Z" },
    { scope: "personal", owner_id: "me", item_type: "site", item_key: "bad", pinned_at: "invalid" },
  ];
  const normalized = normalizeOrderPins(personal, "personal", "me");
  assert.equal(normalized.length, 1);
  assert.deepEqual(getOrderPriorities(global, normalized).categories, ["私密", "公共"]);
  assert.deepEqual(getOrderPriorities(global, normalized).sites, []);
});

test("分类只有全部为私密网站时才使用私密分类颜色", () => {
  const sites = [
    { category: "私密", source: "user" },
    { category: "私密", source: "user" },
    { category: "混合", source: "user" },
    { category: "混合", source: "public" },
    { category: "默认", source: undefined },
  ];
  assert.equal(isPrivateOnlyCategory(sites, "私密"), true);
  assert.equal(isPrivateOnlyCategory(sites, "混合"), false);
  assert.equal(isPrivateOnlyCategory(sites, "默认"), false);
  assert.equal(isPrivateOnlyCategory(sites, "不存在"), false);
});

test("按完整分类选择需要切换的网站，不改变其他分类或已经是目标状态的网站", () => {
  const sites = [
    { id: "a", category: "工具", source: "public" },
    { id: "b", category: "工具", source: "user" },
    { id: "c", category: "工具", source: "user" },
    { id: "d", category: "其他", source: "user" },
  ];
  assert.deepEqual(getCategoryVisibilityCandidates(sites, "工具", "public").map((site) => site.id), ["b", "c"]);
  assert.deepEqual(getCategoryVisibilityCandidates(sites, "工具", "private").map((site) => site.id), ["a"]);
  assert.deepEqual(getCategoryVisibilityCandidates(sites, "工具", "invalid"), []);
});

test("自定义站点地址和图标地址缺少协议时默认补全 https", () => {
  const site = normalizeUserSiteDraft({
    name: "示例",
    url: "example.com",
    icon: "example.com/favicon.ico",
    category: "工具",
    tags: "",
    description: "",
  });

  assert.equal(site.url, "https://example.com/");
  assert.equal(site.icon, "https://example.com/favicon.ico");
  assert.equal(site.category, "工具");
});

test("自定义站点图标地址为空时保持为空", () => {
  const site = normalizeUserSiteDraft({
    name: "示例",
    url: "https://example.com",
    icon: "",
    category: "工具",
  });

  assert.equal(site.icon, "");
});

test("编辑已有网站时保留站内图标和上传图标", () => {
  const draft = { name: "示例", url: "https://example.com", category: "工具" };
  assert.equal(normalizeUserSiteDraft({ ...draft, icon: "icon/test.ico" }).icon, "icon/test.ico");
  assert.equal(normalizeUserSiteDraft({ ...draft, icon: "data:image/x-icon;base64,QQ==" }).icon, "data:image/x-icon;base64,QQ==");
  assert.equal(normalizeUserSiteDraft({ ...draft, icon: "icon/../test.ico" }).icon, "");
});

test("修改公开范围时不改变未编辑的标签、别名或原图标", () => {
  const original = { tags: ["有 空格", "其他"], aliases: ["alias one"], icon: "existing-icon" };
  const draft = { name: "示例", url: "example.com", category: "工具", tags: "有 空格，其他", aliases: "alias one", icon: "existing-icon" };
  const result = preserveUnchangedSiteFields(normalizeUserSiteDraft(draft), draft, original);
  assert.deepEqual(result.tags, original.tags);
  assert.deepEqual(result.aliases, original.aliases);
  assert.equal(result.icon, original.icon);
  assert.deepEqual(preserveUnchangedSiteFields(normalizeUserSiteDraft({ ...draft, tags: "新标签" }), { ...draft, tags: "新标签" }, original).tags, ["新标签"]);
});

test("SVG 图标地址和 ICO 一样只校验 HTTP(S) 地址，不限制扩展名", () => {
  const site = normalizeUserSiteDraft({
    name: "FreeSocks",
    url: "https://freesocks.org/",
    icon: "https://freesocks.org/favicon.svg",
    category: "外网",
  });

  assert.equal(site.icon, "https://freesocks.org/favicon.svg");
});

test("读取远程站点时会清理图标地址空白并归一化协议大小写", () => {
  const site = normalizeRemoteUserSite({
    id: "remote-site",
    name: "FreeSocks",
    url: "https://freesocks.org/",
    icon: " HTTPS://freesocks.org/favicon.svg ",
  });

  assert.equal(site.icon, "https://freesocks.org/favicon.svg");
});

test("读取网站时保留数据库版本用于防止覆盖其他修改", () => {
  const updatedAt = "2026-11-11T10:30:01.123456+00:00";
  const site = normalizeRemoteUserSite({ id: "site-a", name: "示例", url: "https://example.com", updated_at: updatedAt });
  assert.equal(site.updatedAt, updatedAt);
});

test("自定义站点分类为空时拒绝提交", () => {
  const site = normalizeUserSiteDraft({
    name: "示例",
    url: "https://example.com",
    category: "",
  });

  assert.equal(site, null);
});

test("自定义站点会保存并读取别名", () => {
  const draft = normalizeUserSiteDraft({
    name: "百度",
    url: "baidu.com",
    category: "搜索",
    tags: "",
    aliases: "baidu，百度一下 baidu.com",
  });

  assert.deepEqual(draft.aliases, ["baidu", "百度一下", "baidu.com"]);

  const remote = normalizeRemoteUserSite({
    id: "user-site-1",
    name: "百度",
    url: "https://baidu.com",
    category: "搜索",
    aliases: [" baidu ", "", "百度一下"],
  });

  assert.deepEqual(remote.aliases, ["baidu", "百度一下"]);
});

test("公共站点和用户站点会完全按提交时间倒序合并", () => {
  const userSites = [
    { id: "user-old", name: "用户先提交", createdAt: "2026-06-14T08:00:00.000Z" },
    { id: "user-new", name: "用户后提交", createdAt: "2026-06-14T10:00:00.000Z" },
  ];
  const publicSites = [
    { id: "public-newest", name: "超级用户最新提交", createdAt: "2026-06-14T11:00:00.000Z" },
    { id: "public-old", name: "公共旧站点", createdAt: "2026-06-14T09:00:00.000Z" },
  ];

  assert.deepEqual(
    mergeSitesBySubmittedAt(userSites, publicSites).map((site) => site.id),
    ["public-newest", "user-new", "public-old", "user-old"],
  );
});
