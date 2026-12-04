import { sites as rawSites } from "./data/sites.js";
import { posts as rawPosts } from "./data/posts.js";
import { siteMeta } from "./data/site.js";
import { searchEngines as rawSearchEngines } from "./data/search-engines.js";
import { buildSearchUrl, getVisibleSearchEngines, normalizeSearchEngines, selectSearchEngine } from "./lib/search-engines.js";
import { themes } from "./data/themes.js";
import { getPostSearchScore, getSiteSearchScore, matchesPostQuery, matchesSiteQuery } from "./lib/search.js";
import { formatPostReadingTime, getAdjacentPosts, getRelatedPosts } from "./lib/blog.js";
import {
  closeCommandPalette as closeCommandPaletteState,
  getCommandActivationDelay,
  getCommandSections as getCommandSectionsState,
  isCommandActivationBlocked,
  openCommandPalette as openCommandPaletteState,
  runCommandResult as executeCommandResult,
  shouldOpenCommandOnPointerDown,
  shouldRunCommandOnPointerDown,
} from "./lib/command-palette.js";
import { hasSamePublicSites, normalizeCachedPublicSites, normalizePublicSiteRows, runAfterFirstPaint } from "./lib/startup.js";
import {
  createPersonalDataSnapshot,
  mergePersonalData as mergePersonalDataState,
  normalizePersonalData,
  persistPersonalDataAccount,
  switchPersonalDataAccount,
} from "./features/personal-data.js";
import { getAuthAccessToken, isPermanentSessionRefreshError, loadSyncSession as loadStoredSyncSession, normalizeSyncSession, persistSyncSession as persistStoredSyncSession, removeSyncSession } from "./features/sync-session.js";
import {
  getSupabaseConfig,
  requestSupabaseAuth as requestSupabaseAuthApi,
  requestSupabaseRest as requestSupabaseRestApi,
  requestSupabaseRestWithSession,
  revokeSupabaseSession,
} from "./features/supabase.js";
import { getCategorySites, getCategoryVisibilityCandidates, isPrivateOnlyCategory, mergeSitesBySubmittedAt, normalizeRemoteUserSite, normalizeUserSiteDraft, preserveUnchangedSiteFields } from "./features/user-sites.js";
import { getOrderPriorities, getSitePriorityKey, mergeOrderPins, normalizeOrderPins, sortByPriority } from "./features/site-order.js";
import { buildPageViewEvent, getAnalyticsVisitorId } from "./features/analytics.js";
import { getUserSiteGroups, renderUserPage as renderUserPageView, renderUserSiteModal as renderUserSiteModalView } from "./pages/user.js";

/**
 * @typedef {Object} SiteItem
 * @property {string} id
 * @property {string} name
 * @property {string} url
 * @property {string} category
 * @property {string[]} tags
 * @property {string} icon
 * @property {string} description
 * @property {string[]=} aliases
 */

/**
 * @typedef {Object} BlogPost
 * @property {string} id
 * @property {string} title
 * @property {string} summary
 * @property {string} publishedAt
 * @property {string[]} tags
 * @property {string} content
 * @property {string=} contentHtml
 * @property {number=} blockCount
 * @property {{id: string, text: string, depth: number}[]=} toc
 */

/**
 * @typedef {Object} AppFilters
 * @property {string} query
 * @property {string} category
 * @property {string} tag
 * @property {"all"|"favorites"|"recent"} view
 */

const STORAGE_KEYS = {
  theme: "nav-tool.theme",
  themeVersion: "nav-tool.themeVersion",
  themePreset: "nav-tool.themePreset",
  favorites: "nav-tool.favorites",
  recent: "nav-tool.recent",
  workbenchNote: "nav-tool.workbench.note",
  workbenchTodos: "nav-tool.workbench.todos",
  personalUpdatedAt: "nav-tool.personal.updatedAt",
  personalOwner: "nav-tool.personal.owner",
  personalAccountPrefix: "nav-tool.personal.account.",
  globalOrderPins: "nav-tool.order.global",
  personalOrderPinsPrefix: "nav-tool.order.account.",
  publicSites: "nav-tool.publicSites",
  userSites: "nav-tool.userSites",
  syncSession: "nav-tool.sync.session",
  searchEngine: "nav-tool.search.engine",
  searchEngines: "nav-tool.search.engines",
  analyticsVisitorId: "nav-tool.analytics.visitorId",
};

let searchEngines = loadCachedSearchEngines() || normalizeSearchEngines(rawSearchEngines);
const DEFAULT_THEME_PRESET = "aurora";
const DEFAULT_THEME = "dark";
const CURRENT_THEME_VERSION = "2";
const VALID_THEMES = new Set(["dark", "light"]);
const SUPABASE_CONFIG = getSupabaseConfig();

const POSTS_PER_PAGE = 5;
const COMMAND_RESULT_LIMIT = 8;
const RECENT_HISTORY_LIMIT = 20;
const REMOTE_SAVE_DEBOUNCE_MS = 800;
const REMOTE_PUBLIC_SITES_RETRY_DELAYS = [1_500, 4_000, 10_000, 20_000];
const SESSION_REFRESH_AHEAD_MS = 60_000;
const SESSION_REFRESH_RETRY_MS = 60_000;
const COMMAND_TOUCH_ACTIVATION_DELAY_MS = 500;
const WORKBENCH_TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const WORKBENCH_DATE_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  month: "long",
  day: "numeric",
  weekday: "long",
});

/** @type {SiteItem[]} */
const defaultSites = rawSites.map((site) => ({
  ...site,
  tags: Array.isArray(site.tags) ? site.tags : [],
  aliases: Array.isArray(site.aliases) ? site.aliases : [],
}));
const cachedPublicSites = loadCachedPublicSites();

/** @type {BlogPost[]} */
const posts = rawPosts
  .map((post) => ({
    ...post,
    tags: Array.isArray(post.tags) ? post.tags : [],
    content: typeof post.content === "string" ? post.content : String(post.content || ""),
    contentHtml: typeof post.contentHtml === "string" ? post.contentHtml : "",
    blockCount: Number.isFinite(post.blockCount) ? post.blockCount : getMarkdownBlockCount(post.content),
    toc: Array.isArray(post.toc) ? post.toc : [],
  }))
  .sort((left, right) => new Date(right.publishedAt).getTime() - new Date(left.publishedAt).getTime());

let publicSites = cachedPublicSites || [...defaultSites];
let sites = mergeSitesBySubmittedAt([], publicSites);
let categoryOrder = [...new Set(sites.map((site) => site.category))];
let siteIds = new Set(sites.map((site) => site.id));
let siteMap = new Map(sites.map((site) => [site.id, site]));
const postMap = new Map(posts.map((post) => [post.id, post]));
const themeMap = new Map(themes.map((theme) => [theme.id, theme]));
const categoryDescriptions = {
  AI: "把高频模型、检索和内容生成入口压到同一层，减少来回切换。",
  学习: "课程、资料、文档和知识型工具的集中区，适合连续阅读。",
  翻墙: "网络、线路和连接工具入口，优先保证进入主工作流的速度。",
};
const CATEGORY_PREVIEW_LIMIT = 4;
const CATEGORY_MODAL_BATCH_SIZE = 20;

const state = {
  section: "nav",
  query: "",
  category: "all",
  categoryModal: {
    title: "",
    visibleCount: CATEGORY_MODAL_BATCH_SIZE,
  },
  tag: "all",
  view: "all",
  favorites: loadIdSet(STORAGE_KEYS.favorites),
  recent: loadIdList(STORAGE_KEYS.recent),
  theme: getThemeId(document.documentElement.dataset.theme),
  themePreset: getThemePresetId(loadStoredText(STORAGE_KEYS.themePreset)),
  themeShelfExpanded: false,
  themeShowcaseIndex: getThemePresetIndex(loadStoredText(STORAGE_KEYS.themePreset)),
  workbenchNote: loadStoredText(STORAGE_KEYS.workbenchNote),
  workbenchTodos: loadTodoList(STORAGE_KEYS.workbenchTodos),
  workbenchTodoDraft: "",
  userSites: [],
  sitePinOrder: [],
  categoryPinOrder: [],
  userSiteQuery: "",
  userSiteCategory: "all",
  userSiteEditingId: "",
  userSiteEditingSource: "",
  userSiteEditingUpdatedAt: "",
  userSiteEditingOriginal: null,
  userSiteModalOpen: false,
  categoryRename: null,
  userSettingsOpen: false,
  userSiteDraft: {
    name: "",
    url: "",
    icon: "",
    category: "",
    tags: "",
    aliases: "",
    description: "",
    visibility: "private",
  },
  sync: {
    enabled: SUPABASE_CONFIG.enabled,
    signedIn: false,
    isAdmin: false,
    adminCheck: "idle",
    busy: false,
    authMode: "",
    email: "",
    password: "",
    currentPassword: "",
    newPassword: "",
    confirmPassword: "",
    userEmail: "",
    userId: "",
    accessToken: "",
    refreshToken: "",
    expiresAt: 0,
    saveTimer: 0,
    message: SUPABASE_CONFIG.enabled
      ? "登录后会同步收藏、最近访问、便签和待办。"
      : "当前为本地模式。配置 Supabase 后可开启跨设备同步。",
  },
  now: Date.now(),
  engineQuery: "",
  searchEngine: loadStoredText(STORAGE_KEYS.searchEngine) || selectSearchEngine(searchEngines).id,
  blogQuery: "",
  blogTag: "all",
  blogPage: 1,
  selectedPostId: posts[0]?.id || "",
  postsPerPage: POSTS_PER_PAGE,
  passwordRecoveryPending: hasPasswordRecoveryHash(window.location.hash),
  commandOpen: false,
  commandQuery: "",
  commandIndex: 0,
  nextRouteMode: "replace",
  activeHeadingId: "",
  pendingScrollTop: false,
};
state.searchEngine = getSearchEngineId(state.searchEngine);
let globalOrderPins = loadCachedOrderPins(STORAGE_KEYS.globalOrderPins, "global");
let personalOrderPins = [];
let orderMutationGeneration = 0;
let globalOrderLoadGeneration = 0;
let personalOrderLoadGeneration = 0;
updateOrderPriorities();

const root = document.querySelector("#app");
const refs = {};
let commandFocusRetryId = 0;
let lastTrackedPagePath = "";
let publicSitesRetryTimer = 0;
let publicSitesLoading = false;
let searchEnginesLoading = false;
let adminRoleLookupGeneration = 0;
let siteMutationGeneration = 0;
let userSessionGeneration = 0;
let publicSitesLoaded = Boolean(cachedPublicSites);
let syncSessionRefreshTimer = 0;
let syncSessionRefreshPromise = null;
let syncResumePromise = null;
let articleScrollFrame = 0;
let commandResultsCache = [];
let commandTouchActivationAt = 0;
const visibleSitesCache = new Map();
const filteredPostsCache = new Map();

window.handleIconError = handleIconError;
if (!redirectCanonicalHost()) {
  init();
}

function redirectCanonicalHost() {
  const canonicalHost = new URL(siteMeta.url).hostname;
  if (window.location.hostname !== `www.${canonicalHost}`) {
    return false;
  }

  const target = new URL(window.location.href);
  target.hostname = canonicalHost;
  window.location.replace(target.toString());
  return true;
}

function init() {
  if ("scrollRestoration" in window.history) {
    window.history.scrollRestoration = "manual";
  }

  root.innerHTML = createShell();

  refs.sectionTabs = root.querySelector('[data-role="section-tabs"]');
  refs.themeShelf = root.querySelector('[data-role="theme-shelf"]');
  refs.summary = root.querySelector('[data-role="summary"]');
  refs.heroSearch = root.querySelector('[data-role="hero-search"]');
  refs.stats = root.querySelector('[data-role="stats"]');
  refs.toolbar = root.querySelector('[data-role="toolbar"]');
  refs.content = root.querySelector('[data-role="content"]');
  refs.commandPalette = root.querySelector('[data-role="command-palette"]');

  root.addEventListener("input", handleInput);
  root.addEventListener("toggle", (event) => {
    if (event.target.matches(".nav-tags")) state.navTagsOpen = event.target.open;
    if (event.target.matches(".personal-layer--compact")) {
      state.workbenchOpen = event.target.open;
      if (state.workbenchOpen && !event.target.querySelector(".workbench")) {
        event.target.insertAdjacentHTML("beforeend", renderWorkbench());
        syncWorkbenchClock();
      } else if (!state.workbenchOpen) {
        event.target.querySelector(".workbench")?.remove();
      }
    }
  }, true);
  root.addEventListener("pointerdown", handlePointerDown, true);
  root.addEventListener("click", handleClick);
  window.addEventListener("keydown", handleKeydown);
  window.addEventListener("popstate", handlePopState);
  window.addEventListener("hashchange", handlePopState);
  window.addEventListener("scroll", handleScroll, { passive: true });
  window.addEventListener("pagehide", flushPendingRemotePersonalSave);
  window.addEventListener("online", handleNetworkOnline);
  document.addEventListener("visibilitychange", handleVisibilityChange);

  hydrateFromLocation();
  syncTheme(state.theme);
  startWorkbenchClock();
  render();
  schedulePostPaintStartup();
}

function schedulePostPaintStartup() {
  runAfterFirstPaint(() => {
    const deferPageView = state.passwordRecoveryPending;
    document.documentElement.classList.add("is-bg-ready");
    if (!deferPageView) {
      trackPageView();
    }
    loadRemotePublicSites();
    loadRemoteSearchEngines();
    loadGlobalOrderPins();
    runAfterFirstPaint(() => {
      handlePasswordRecoveryRedirect().then((handled) => {
        if (!handled) {
          restoreSyncSession();
        }
        if (deferPageView) {
          trackPageView();
        }
      });
    }, window);
  }, window);
}

function createShell() {
  return `
    <div class="app-shell">
      <header class="panel hero">
        <div class="hero__copy">
          <p class="eyebrow">SIGNAL START PAGE</p>
          <div class="hero__title-row">
            <h1>少昊导航</h1>
            <div class="hero__controls">
              <button type="button" class="command-bar" data-action="open-command" data-role="command-bar">
                <span class="command-bar__label">全站搜索</span>
                <span class="command-bar__hint">Ctrl + K</span>
              </button>
              <div class="section-tabs" data-role="section-tabs"></div>
            </div>
          </div>
          <p class="hero__summary" data-role="summary"></p>
          <div class="hero__search" data-role="hero-search"></div>
        </div>
        <div class="hero__aside">
          <div class="theme-shelf" data-role="theme-shelf"></div>
          <div class="stats-grid" data-role="stats"></div>
        </div>
      </header>

      <section class="panel toolbar" data-role="toolbar"></section>

      <main class="content" data-role="content"></main>

      <div class="scroll-action-group" aria-label="页面滚动快捷按钮">
        <button type="button" class="scroll-action-button" data-action="scroll-bottom">直达底部</button>
        <button type="button" class="scroll-action-button" data-action="scroll-top">回到顶部</button>
      </div>
    </div>

    <div data-role="command-palette"></div>
  `;
}

function handleInput(event) {
  if (event.target.matches('[data-role="engine-search"]')) {
    state.engineQuery = event.target.value;
    return;
  }

  if (event.target.matches('[data-role="search"]')) {
    state.query = event.target.value;
    renderNavSearchState();
    return;
  }

  if (event.target.matches('[data-role="blog-search"]')) {
    state.blogQuery = event.target.value;
    state.blogPage = 1;
    renderBlogSearchState();
    return;
  }

  if (event.target.matches('[data-role="workbench-note"]')) {
    state.workbenchNote = event.target.value;
    saveWorkbenchNote();
    return;
  }

  if (event.target.matches('[data-role="workbench-todo-input"]')) {
    state.workbenchTodoDraft = event.target.value;
    return;
  }

  if (event.target.matches('[data-role="sync-email"]')) {
    state.sync.email = event.target.value;
    return;
  }

  if (event.target.matches('[data-role="sync-password"]')) {
    state.sync.password = event.target.value;
    return;
  }

  if (event.target.matches('[data-role="sync-current-password"]')) {
    state.sync.currentPassword = event.target.value;
    return;
  }

  if (event.target.matches('[data-role="sync-new-password"]')) {
    state.sync.newPassword = event.target.value;
    return;
  }

  if (event.target.matches('[data-role="sync-confirm-password"]')) {
    state.sync.confirmPassword = event.target.value;
    return;
  }

  if (event.target.matches('[data-role="user-site-search"]')) {
    state.userSiteQuery = event.target.value;
    render({ preserveScroll: true, focusSelector: '[data-role="user-site-search"]' });
    return;
  }

  if (event.target.matches('[data-role="user-site-category-filter"]')) {
    state.userSiteCategory = event.target.value;
    render({ preserveScroll: true, focusSelector: '[data-role="user-site-category-filter"]' });
    return;
  }

  if (event.target.matches('[data-role="category-rename-name"]') && state.categoryRename) {
    state.categoryRename.name = event.target.value;
    return;
  }

  if (event.target.matches('[data-role="category-rename-select"]') && state.categoryRename) {
    if (event.target.value) {
      state.categoryRename.name = event.target.value;
      render({ preserveScroll: true, focusSelector: '[data-role="category-rename-name"]' });
    }
    return;
  }

  if (event.target.matches("[data-user-site-category-select]")) {
    state.userSiteDraft.category = event.target.value;
    render();
    return;
  }

  if (event.target.matches("[data-user-site-tag-select]")) {
    appendUserSiteDraftTag(event.target.value);
    render();
    return;
  }

  const userSiteField = event.target.closest("[data-user-site-field]");
  if (userSiteField) {
    const field = userSiteField.dataset.userSiteField;
    if (field && Object.prototype.hasOwnProperty.call(state.userSiteDraft, field)) {
      state.userSiteDraft[field] = userSiteField.value;
    }
    return;
  }

  if (event.target.matches('[data-role="command-search"]')) {
    state.commandQuery = event.target.value;
    state.commandIndex = 0;
    syncCommandPaletteResults({ maintainFocus: true });
  }
}
function handlePointerDown(event) {
  const actionButton = event.target.closest("button[data-action]");
  const commandSiteLink = state.commandOpen ? event.target.closest(".command-palette a[data-site-id]") : null;

  if (commandSiteLink && shouldRunCommandOnPointerDown(event)) {
    event.preventDefault();
    event.stopPropagation();
    refs.commandInput?.blur();
    runCommandResult({ kind: "site", id: commandSiteLink.dataset.siteId });
    return;
  }

  if (!actionButton) {
    return;
  }

  const { action, commandKind, commandId } = actionButton.dataset;

  if (action === "open-command") {
    if (!shouldOpenCommandOnPointerDown(event)) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    openCommandPalette({ activationDelay: 0 });
    syncCommandPaletteResults({ maintainFocus: true });
    return;
  }

  if (action !== "run-command" || !shouldRunCommandOnPointerDown(event)) {
    return;
  }

  event.preventDefault();
  event.stopPropagation();
  runCommandResult({ kind: commandKind, id: commandId });
}
function handleClick(event) {
  const actionButton = event.target.closest("button[data-action]");
  const routeLink = event.target.closest("a[data-route-kind]");
  const siteLink = event.target.closest("a[data-site-id]");

  if (actionButton) {
    const { action, value, siteId, siteSource, postId, commandKind, commandId } = actionButton.dataset;

    if (action === "open-command") {
      if (event.detail !== 0) {
        if (state.commandOpen) {
          return;
        }

        openCommandPalette({
          activationDelay: getCommandActivationDelay(event, COMMAND_TOUCH_ACTIVATION_DELAY_MS),
        });
        syncCommandPaletteResults({ maintainFocus: true });
        return;
      }

      openCommandPalette({ activationDelay: 0 });
      syncCommandPaletteResults({ maintainFocus: true });
      return;
    }
    if (action === "run-command") {
      event.preventDefault();
      if (actionButton.closest(".command-palette") && isCommandActivationBlocked(commandTouchActivationAt, performance.now())) {
        return;
      }
      runCommandResult({ kind: commandKind, id: commandId });
      return;
    }
    if (action === "set-search-engine") {
      state.searchEngine = getSearchEngineId(value);
      localStorage.setItem(STORAGE_KEYS.searchEngine, state.searchEngine);
      syncSearchEngineControls();
      return;
    }

    if (action === "scroll-bottom") {
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "smooth" });
      return;
    }

    if (action === "scroll-top") {
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    if (action === "submit-engine-search") {
      submitEngineSearch();
      return;
    }

    if (action === "close-command") {
      closeCommandPalette();
      renderCommandPaletteState();
      return;
    }


    if (action === "toggle-theme") {
      syncTheme(state.theme === "dark" ? "light" : "dark");
      render();
      return;
    }

    if (action === "toggle-theme-shelf") {
      syncThemeShelfExpanded(!state.themeShelfExpanded);
      render();
      return;
    }

    if (action === "set-theme-preset" && value) {
      syncThemePreset(value);
      render();
      return;
    }

    if (action === "prev-theme-showcase") {
      shiftThemeShowcase(-1);
      render();
      return;
    }

    if (action === "next-theme-showcase") {
      shiftThemeShowcase(1);
      render();
      return;
    }

    if (action === "set-theme-showcase" && value) {
      syncThemeShowcase(value);
      render();
      return;
    }

    if (action === "set-section") {
      const nextSection = getSectionId(value);
      if (nextSection === "user" && state.section !== "user") {
        state.userSiteQuery = "";
        state.userSiteCategory = "all";
      }
      state.section = nextSection;
      state.categoryModal.title = "";
      state.userSiteModalOpen = false;
      state.categoryRename = null;
      state.userSettingsOpen = false;
      state.nextRouteMode = "push";
      render();
      scrollPageTop();
      return;
    }

    if (action === "set-view") {
      state.view = value;
      render();
      return;
    }

    if (action === "set-category") {
      state.category = value;
      state.categoryModal.title = "";
      if (value !== "all" && state.tag !== "all") {
        const allowedTags = new Set(getTagCounts().map((entry) => entry.tag));
        if (!allowedTags.has(state.tag)) {
          state.tag = "all";
        }
      }
      render();
      return;
    }

    if (action === "set-tag") {
      state.tag = value;
      render();
      return;
    }

    if (action === "set-blog-tag") {
      state.blogTag = value;
      state.blogPage = 1;
      state.section = "blog-list";
      state.nextRouteMode = "push";
      render();
      scrollPageTop();
      return;
    }

    if (action === "reset-filters") {
      resetNavFilters();
      render();
      return;
    }

    if (action === "reset-blog-filters") {
      resetBlogFilters();
      state.section = "blog-list";
      state.nextRouteMode = "push";
      render();
      scrollPageTop();
      return;
    }

    if (action === "add-workbench-todo") {
      if (addWorkbenchTodo()) {
        render();
        focusWorkbenchTodoInput();
      }
      return;
    }

    if (action === "toggle-workbench-todo") {
      toggleWorkbenchTodo(value);
      render();
      return;
    }

    if (action === "remove-workbench-todo") {
      removeWorkbenchTodo(value);
      render();
      return;
    }

    if (action === "clear-workbench-done") {
      clearCompletedWorkbenchTodos();
      render();
      return;
    }

    if (action === "open-category-modal") {
      if (!getCurrentCategoryGroups().some((group) => group.title === value)) return;
      state.categoryModal.title = value;
      state.categoryModal.visibleCount = CATEGORY_MODAL_BATCH_SIZE;
      render({ preserveScroll: true, focusSelector: ".category-modal__close" });
      return;
    }

    if (action === "close-category-modal") {
      closeCategoryModal();
      return;
    }

    if (action === "sync-sign-in") {
      signInSyncAccount();
      return;
    }

    if (action === "sync-sign-up") {
      signUpSyncAccount();
      return;
    }

    if (action === "sync-reset-password") {
      sendPasswordResetEmail();
      return;
    }

    if (action === "sync-update-password") {
      updateSyncPassword();
      return;
    }

    if (action === "sync-now") {
      syncPersonalDataNow();
      return;
    }

    if (action === "sync-sign-out") {
      signOutSyncAccount();
      return;
    }

    if (action === "open-add-user-site") {
      openAddUserSiteModal();
      return;
    }

    if (action === "open-user-settings") {
      state.userSettingsOpen = true;
      state.userSiteModalOpen = false;
      state.categoryRename = null;
      render({ focusSelector: '[data-action="close-user-settings"]' });
      return;
    }

    if (action === "close-user-settings") {
      state.userSettingsOpen = false;
      render();
      return;
    }

    if (action === "add-user-site") {
      addUserSite();
      return;
    }

    if (action === "identify-user-site") {
      identifyUserSiteFromUrl();
      return;
    }

    if (action === "edit-user-site" && siteId) {
      startEditingUserSite(siteId, siteSource);
      return;
    }

    if (action === "cancel-edit-user-site") {
      cancelEditingUserSite();
      return;
    }

    if (action === "remove-user-site" && siteId) {
      removeUserSite(siteId, siteSource);
      return;
    }

    if (action === "set-category-visibility" && value) {
      setCategoryVisibility(value, actionButton.dataset.visibility);
      return;
    }

    if (action === "pin-category" && value) {
      pinCategory(value);
      return;
    }

    if (action === "pin-site" && siteId) {
      pinSite(siteId, siteSource, Boolean(actionButton.closest(".category-modal")));
      return;
    }

    if (action === "rename-category" && value) {
      openCategoryRename(value);
      return;
    }

    if (action === "cancel-category-rename") {
      cancelCategoryRename();
      return;
    }

    if (action === "save-category-rename") {
      saveCategoryRename();
      return;
    }

    if (action === "toggle-favorite" && siteId) {
      toggleFavorite(siteId);
      render();
      return;
    }

    if (action === "open-post" && postId && postMap.has(postId)) {
      openPost(postId);
      render();
      scrollPageTop();
      return;
    }

    if (action === "back-to-blog") {
      state.section = "blog-list";
      state.nextRouteMode = "push";
      render();
      scrollPageTop();
      return;
    }

    if (action === "set-blog-page") {
      state.blogPage = clampPage(Number(value));
      state.section = "blog-list";
      state.nextRouteMode = "push";
      render();
      scrollPageTop();
      return;
    }

    if (action === "jump-heading" && value) {
      state.activeHeadingId = value;
      syncActiveTocLink();
      document.getElementById(value)?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }

    if (action === "copy-post-link") {
      copyCurrentPostLink().catch(() => {
        setTransientStatus("复制文章链接失败，请手动复制地址。");
      });
      return;
    }
  }

  if (routeLink) {
    return;
  }

  if (siteLink) {
    if (state.commandOpen && siteLink.closest(".command-palette")) {
      event.preventDefault();
      if (isCommandActivationBlocked(commandTouchActivationAt, performance.now())) {
        return;
      }
      runCommandResult({ kind: "site", id: siteLink.dataset.siteId });
      return;
    }

    trackRecent(siteLink.dataset.siteId);
    render();
  }
}

function handleKeydown(event) {
  // IME confirmation belongs to the input method, never to form shortcuts.
  if (event.isComposing || event.keyCode === 229) {
    return;
  }

  if (event.key === "Escape" && state.categoryRename) {
    event.preventDefault();
    cancelCategoryRename();
    return;
  }

  if (event.key === "Enter" && state.categoryRename && event.target.matches('[data-role="category-rename-name"]')) {
    event.preventDefault();
    saveCategoryRename();
    return;
  }

  if (event.key === "Escape" && state.userSiteModalOpen) {
    event.preventDefault();
    cancelEditingUserSite();
    return;
  }

  if (event.key === "Escape" && state.userSettingsOpen) {
    event.preventDefault();
    state.userSettingsOpen = false;
    render();
    return;
  }

  if (event.key === "Escape" && state.categoryModal.title && !state.commandOpen) {
    event.preventDefault();
    closeCategoryModal();
    return;
  }

  if (event.target.matches('[data-role="engine-search"]') && event.key === "Enter") {
    event.preventDefault();
    submitEngineSearch();
    return;
  }

  if (event.target.matches('[data-role="workbench-todo-input"]') && event.key === "Enter") {
    event.preventDefault();
    if (addWorkbenchTodo()) {
      render();
      focusWorkbenchTodoInput();
    }
    return;
  }

  if (event.target.matches('[data-role="sync-password"]') && event.key === "Enter") {
    event.preventDefault();
    signInSyncAccount();
    return;
  }

  if (event.target.matches('[data-user-site-field]') && event.key === "Enter") {
    event.preventDefault();
    addUserSite();
    return;
  }

  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    openCommandPalette();
    syncCommandPaletteResults({ maintainFocus: true });
    return;
  }

  if (!state.commandOpen) {
    return;
  }

  if (event.key === "Tab") {
    const controls = [...refs.commandPalette.querySelectorAll('input, button, a[href]')]
      .filter((element) => !element.disabled && element.getClientRects().length > 0
        && !element.classList.contains("command-overlay__backdrop"));
    const first = controls[0];
    const last = controls.at(-1);
    if (first && (event.shiftKey
      ? document.activeElement === first || !controls.includes(document.activeElement)
      : document.activeElement === last || !controls.includes(document.activeElement))) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
    return;
  }

  if (event.key === "Escape") {
    event.preventDefault();
    closeCommandPalette();
    renderCommandPaletteState();
    return;
  }

  const commandResults = commandResultsCache;
  if (commandResults.length === 0) {
    return;
  }

  if (event.key === "ArrowDown") {
    event.preventDefault();
    state.commandIndex = (state.commandIndex + 1) % commandResults.length;
    syncCommandSelection();
    return;
  }

  if (event.key === "ArrowUp") {
    event.preventDefault();
    state.commandIndex = (state.commandIndex - 1 + commandResults.length) % commandResults.length;
    syncCommandSelection();
    return;
  }

  if (event.key === "Enter") {
    // Links and buttons activated with Tab keep their native keyboard behavior.
    if (!event.target.matches('[data-role="command-search"]')) {
      return;
    }
    event.preventDefault();
    runCommandResult(commandResults[state.commandIndex]);
  }
}
function render(options = {}) {
  resetDerivedDataCaches();
  const scrollY = options.preserveScroll ? window.scrollY : null;
  const previousModalTitle = refs.categoryModalScroller?.closest(".category-modal")?.dataset.categoryTitle;
  const previousModalScroll = refs.categoryModalScroller?.scrollTop;
  state.blogPage = clampPage(state.blogPage);
  const userCategoryModalOpen = state.section === "user" && Boolean(state.categoryModal.title)
    && getCurrentCategoryGroups().some((group) => group.title === state.categoryModal.title);
  if (state.section === "user" && state.categoryModal.title && !userCategoryModalOpen) state.categoryModal.title = "";
  document.documentElement.classList.toggle("has-user-modal", state.userSiteModalOpen || Boolean(state.categoryRename) || state.userSettingsOpen || userCategoryModalOpen);
  root.querySelector(".app-shell")?.classList.toggle("is-article-view", state.section === "blog-detail");
  root.querySelector(".app-shell")?.classList.toggle("is-user-view", state.section === "user" || state.section === "login");
  root.querySelector(".app-shell")?.classList.toggle("is-login-view", state.section === "login");
  refs.themeShelf.classList.toggle("is-expanded", state.themeShelfExpanded);
  refs.themeShelf.innerHTML = renderThemeShelf();
  refs.themeToggle = refs.themeShelf.querySelector('[data-role="theme-toggle"]');
  if (refs.themeToggle) {
    refs.themeToggle.textContent = state.theme === "dark" ? "浅色底" : "深色底";
  }
  refs.sectionTabs.innerHTML = renderSectionTabs();
  refs.toolbar.classList.toggle("toolbar--nav", state.section === "nav");
  refs.summary.textContent = buildSummary();
  refs.heroSearch.innerHTML = ["nav", "blog-list", "user"].includes(state.section) ? renderHeroSearch() : "";
  refs.stats.innerHTML = state.section === "login" ? "" : state.section === "user" ? renderUserStats() : state.section === "blog-list" || state.section === "blog-detail" ? renderBlogStats() : renderNavStats();
  refs.toolbar.innerHTML = renderToolbar();
  refs.content.innerHTML = renderContent();
  renderCommandPaletteState({ maintainFocus: state.commandOpen });

  refs.searchInput = refs.toolbar.querySelector('[data-role="search"]');
  if (refs.searchInput) {
    refs.searchInput.value = state.query;
  }

  refs.blogSearchInput = refs.toolbar.querySelector('[data-role="blog-search"]');
  if (refs.blogSearchInput) {
    refs.blogSearchInput.value = state.blogQuery;
  }

  refs.engineSearchInput = refs.heroSearch.querySelector('[data-role="engine-search"]');
  syncHeroSearchBox();
  syncContentRefs();
  if (refs.categoryModalScroller && previousModalTitle === state.categoryModal.title && previousModalScroll != null) {
    refs.categoryModalScroller.scrollTop = previousModalScroll;
  }

  syncActiveHeading();
  syncActiveTocLink();
  syncWorkbenchClock();
  if (!state.passwordRecoveryPending) {
    syncRoute(state.nextRouteMode);
  }
  state.nextRouteMode = "replace";
  updateSeo();

  if (state.pendingScrollTop) {
    state.pendingScrollTop = false;
    scrollToCurrentSectionTop();
  }

  if (options.focusSelector) {
    requestAnimationFrame(() => {
      const node = root.querySelector(options.focusSelector);
      node?.focus({ preventScroll: true });
      if (typeof node?.selectionStart === "number") {
        const position = node.value.length;
        node.setSelectionRange(position, position);
      }
    });
  }

  if (scrollY !== null) {
    requestAnimationFrame(() => {
      window.scrollTo({ top: scrollY, left: 0, behavior: "auto" });
    });
  }
}

function syncContentRefs() {
  refs.workbenchTodoInput = refs.content.querySelector('[data-role="workbench-todo-input"]');
  if (refs.workbenchTodoInput) {
    refs.workbenchTodoInput.value = state.workbenchTodoDraft;
  }

  refs.syncStatus = refs.content.querySelector('[data-role="sync-status"]');
  refs.categoryModalScroller = refs.content.querySelector('[data-role="category-modal-scroller"]');
  if (refs.categoryModalScroller) {
    refs.categoryModalScroller.addEventListener("scroll", handleCategoryModalScroll);
  }
}

function renderCommandPaletteState({ maintainFocus = false } = {}) {
  refs.commandPalette.innerHTML = renderCommandPalette();
  syncCommandScrollLock();

  refs.commandInput = refs.commandPalette.querySelector('[data-role="command-search"]');
  if (!state.commandOpen || !refs.commandInput) {
    return;
  }

  refs.commandInput.value = state.commandQuery;

  if (!maintainFocus) {
    return;
  }

  focusCommandInput();
}

function syncCommandScrollLock() {
  document.documentElement.classList.toggle("is-command-open", state.commandOpen);
  document.body.classList.toggle("is-command-open", state.commandOpen);
}

function syncCommandPaletteResults({ maintainFocus = false } = {}) {
  if (!state.commandOpen) {
    renderCommandPaletteState();
    return;
  }

  refs.commandInput = refs.commandPalette.querySelector('[data-role="command-search"]');
  const resultsNode = refs.commandPalette.querySelector('.command-results');
  if (!refs.commandInput || !resultsNode) {
    renderCommandPaletteState({ maintainFocus });
    return;
  }

  const { flatResults, markup } = buildCommandResultsMarkup();
  resultsNode.classList.toggle("is-empty", flatResults.length === 0);
  resultsNode.innerHTML = markup;
  refs.commandInput.value = state.commandQuery;

  if (!maintainFocus) {
    return;
  }

  focusCommandInput();
}

function syncCommandSelection() {
  const items = refs.commandPalette.querySelectorAll(".command-item");
  let activeItem = null;

  items.forEach((item, index) => {
    const isActive = index === state.commandIndex;
    item.classList.toggle("is-active", isActive);
    if (isActive) {
      activeItem = item;
    }
  });

  activeItem?.scrollIntoView({ block: "nearest" });
}
function focusCommandInput() {
  clearCommandFocusRetry();

  const deadline = performance.now() + 400;

  const applyFocus = () => {
    const input = refs.commandPalette.querySelector('[data-role="command-search"]');
    if (!state.commandOpen || !input) {
      clearCommandFocusRetry();
      return;
    }

    refs.commandInput = input;
    if (document.activeElement !== input) {
      input.focus({ preventScroll: true });
    }
    input.setSelectionRange(state.commandQuery.length, state.commandQuery.length);
    refs.commandPalette.querySelector('.command-item.is-active')?.scrollIntoView({ block: 'nearest' });

    if (document.activeElement === input || performance.now() >= deadline) {
      clearCommandFocusRetry();
      return;
    }

    commandFocusRetryId = window.setTimeout(applyFocus, 16);
  };

  requestAnimationFrame(applyFocus);
}

function clearCommandFocusRetry() {
  if (!commandFocusRetryId) {
    return;
  }

  window.clearTimeout(commandFocusRetryId);
  commandFocusRetryId = 0;
}
function renderSectionTabs() {
  const items = [
    { value: "nav", label: "导航" },
    { value: "blog-list", label: "博客" },
    { value: "user", label: "用户" },
  ];

  return items
    .map(
      (item) => `
        <a
          class="section-tab ${isSectionActive(item.value) ? "is-active" : ""}"
          href="${escapeHTML(getSectionHref(item.value))}"
        >
          ${escapeHTML(item.label)}
        </a>
      `,
    )
    .join("");
}

function renderNavStats() {
  const visibleSites = getVisibleSites();
  const favoriteCount = sites.filter((site) => state.favorites.has(site.id)).length;
  const recentCount = state.recent.filter((id) => siteIds.has(id)).length;

  return [
    createStatCard("站点总数", String(sites.length)),
    createStatCard("当前命中", String(visibleSites.length)),
    createStatCard("已收藏", String(favoriteCount)),
    createStatCard("最近打开", String(recentCount)),
  ].join("");
}

function renderUserStats() {
  const managedSites = state.sync.signedIn ? (state.sync.isAdmin ? sites : state.userSites) : [];
  const managedIds = new Set(managedSites.map((site) => site.id));
  const matchingCount = getUserSiteGroups(state, managedSites).reduce((count, group) => count + group.sites.length, 0);
  const favoriteCount = managedSites.filter((site) => state.favorites.has(site.id)).length;
  const recentCount = state.recent.filter((id) => managedIds.has(id)).length;

  return [
    createStatCard("站点总数", String(managedSites.length)),
    createStatCard("当前命中", String(matchingCount)),
    createStatCard("已收藏", String(favoriteCount)),
    createStatCard("最近打开", String(recentCount)),
  ].join("");
}

function renderBlogStats() {
  const filteredPosts = getFilteredPosts();
  const totalPages = getTotalBlogPages(filteredPosts);
  const uniqueTags = new Set(posts.flatMap((post) => post.tags)).size;
  const latestDate = posts[0] ? formatShortDate(posts[0].publishedAt) : "--";

  return [
    createStatCard("文章总数", String(posts.length)),
    createStatCard("标签数量", String(uniqueTags)),
    createStatCard("当前页", `${state.blogPage}/${totalPages}`),
    createStatCard("最新发布", latestDate),
  ].join("");
}

function renderThemePalette() {
  return getThemeShelfThemes()
    .map((theme) => `
      <button
        type="button"
        class="theme-thumb ${getShowcaseTheme()?.id === theme.id ? "is-active" : ""}"
        data-action="set-theme-showcase"
        data-value="${escapeHTML(theme.id)}"
        aria-pressed="${getShowcaseTheme()?.id === theme.id ? "true" : "false"}"
      >
        <span
          class="theme-thumb__preview"
          style="--theme-card-preview: ${escapeHTML(theme.preview)}; --theme-card-glow: ${escapeHTML(theme.previewGlow)};"
          aria-hidden="true"
        ></span>
        <span class="theme-thumb__body">
          <strong>${escapeHTML(theme.label)}</strong>
          <small>${escapeHTML(theme.badge)}</small>
        </span>
      </button>
    `)
    .join("");
}

function renderFeaturedThemeCard(theme) {
  return `
    <article class="theme-feature">
      <div
        class="theme-feature__preview"
        style="--theme-card-preview: ${escapeHTML(theme.preview)}; --theme-card-glow: ${escapeHTML(theme.previewGlow)};"
        aria-hidden="true"
      >
        <span class="theme-feature__badge">${escapeHTML(theme.badge)}</span>
        <span class="theme-feature__status">当前使用</span>
        <span class="theme-feature__sticker">${escapeHTML(theme.sticker)}</span>
        <span class="theme-feature__charm">${escapeHTML(theme.charm)}</span>
        <span class="theme-feature__spark theme-feature__spark--a"></span>
        <span class="theme-feature__spark theme-feature__spark--b"></span>
      </div>
      <div class="theme-feature__body">
        <div class="theme-feature__head">
          <div>
            <p class="theme-feature__eyebrow">当前主视觉</p>
            <h3>${escapeHTML(theme.label)}</h3>
          </div>
          <span class="theme-feature__mood">${escapeHTML(theme.mood)}</span>
        </div>
        <p class="theme-feature__summary">${escapeHTML(theme.summary)}</p>
        <div class="theme-feature__meta">
          <span>支持浅色 / 深色底</span>
          <span>即时切换</span>
          <span>首页头图联动</span>
        </div>
      </div>
    </article>
  `;
}

function renderThemeShowcase() {
  const theme = getShowcaseTheme();
  const shelfThemes = getThemeShelfThemes();

  if (!theme || shelfThemes.length === 0) {
    return "";
  }

  return `
    <section class="theme-showcase">
      <div class="theme-showcase__head">
        <div>
          <p class="theme-showcase__eyebrow">主题预览</p>
          <strong>${escapeHTML(theme.label)}</strong>
        </div>
        <div class="theme-showcase__controls">
          <button type="button" class="theme-nav" data-action="prev-theme-showcase" aria-label="查看上一个主题">‹</button>
          <span class="theme-showcase__count">${state.themeShowcaseIndex + 1} / ${shelfThemes.length}</span>
          <button type="button" class="theme-nav" data-action="next-theme-showcase" aria-label="查看下一个主题">›</button>
        </div>
      </div>
      <div class="theme-spotlight">
        <button
          type="button"
          class="theme-spotlight__preview"
          data-action="set-theme-preset"
          data-value="${escapeHTML(theme.id)}"
          style="--theme-card-preview: ${escapeHTML(theme.preview)}; --theme-card-glow: ${escapeHTML(theme.previewGlow)};"
          aria-label="立即换成 ${escapeHTML(theme.label)}"
        >
          <span class="theme-card__badge">${escapeHTML(theme.badge)}</span>
          <span class="theme-card__sticker">${escapeHTML(theme.sticker)}</span>
          <span class="theme-card__spark theme-card__spark--a"></span>
          <span class="theme-card__spark theme-card__spark--b"></span>
        </button>
        <div class="theme-spotlight__body">
          <div class="theme-spotlight__title">
            <div>
              <h4>${escapeHTML(theme.label)}</h4>
              <p>${escapeHTML(theme.mood)}</p>
            </div>
            <span class="theme-feature__mood">${escapeHTML(theme.charm)}</span>
          </div>
          <p class="theme-spotlight__summary">${escapeHTML(theme.summary)}</p>
          <div class="theme-spotlight__meta">
            <span>${escapeHTML(theme.sticker)}</span>
            <span>${escapeHTML(theme.charm)}</span>
            <span>主视觉联动</span>
          </div>
          <button type="button" class="theme-spotlight__apply" data-action="set-theme-preset" data-value="${escapeHTML(theme.id)}">
            立即换成 ${escapeHTML(theme.label)}
          </button>
        </div>
      </div>
      <div class="theme-palette">${renderThemePalette()}</div>
    </section>
  `;
}

function renderThemeShelf() {
  const preset = getThemePreset();
  const [swatchStart = "#98d5d2", swatchEnd = "#ddeff6"] = preset.swatch || [];

  return `
    <button
      type="button"
      class="theme-shelf__trigger"
      data-action="toggle-theme-shelf"
      aria-expanded="${state.themeShelfExpanded ? "true" : "false"}"
    >
      <div class="theme-shelf__title">
        <span>氛围主题</span>
        <strong>切换主视觉</strong>
      </div>
      <div class="theme-shelf__meta">
        <span class="theme-shelf__current">
          <span
            class="theme-shelf__swatch"
            style="--swatch-start: ${escapeHTML(swatchStart)}; --swatch-end: ${escapeHTML(swatchEnd)};"
            aria-hidden="true"
          ></span>
          ${escapeHTML(preset.label)}
        </span>
        <span class="theme-shelf__caret" aria-hidden="true"></span>
      </div>
    </button>
    <div class="theme-shelf__body" ${state.themeShelfExpanded ? "" : "hidden"}>
      ${renderThemeShowcase()}
    </div>
  `;
}

function renderHeroSearch() {
  const activeEngine = getActiveSearchEngine();

  return `
    <section class="hero-search-panel">
      <div class="hero-search-panel__field">
        <input
          type="search"
          data-role="engine-search"
          class="hero-search-panel__input"
          inputmode="search"
          autocomplete="off"
              spellcheck="false"
          placeholder="${escapeHTML(activeEngine.placeholder)}"
        >
        <button type="button" class="hero-search-panel__submit" data-action="submit-engine-search">搜索</button>
      </div>
      <div class="hero-search-panel__engines">
        ${renderSearchEngineChips()}
      </div>
    </section>
  `;
}

function renderSearchEngineChips() {
  return getVisibleSearchEngines(searchEngines).map((engine) => `
          <button
            type="button"
            class="engine-chip ${state.searchEngine === engine.id ? "is-active" : ""}"
            data-action="set-search-engine"
            data-value="${escapeHTML(engine.id)}"
            aria-pressed="${state.searchEngine === engine.id ? "true" : "false"}"
          >
            ${escapeHTML(engine.label)}
          </button>
        `).join("");
}

function syncHeroSearchBox() {
  if (!refs.engineSearchInput) {
    return;
  }

  refs.engineSearchInput.value = state.engineQuery;
  refs.engineSearchInput.placeholder = getActiveSearchEngine().placeholder;
}

function syncSearchEngineControls() {
  refs.heroSearch.querySelectorAll('[data-action="set-search-engine"]').forEach((button) => {
    const isActive = button.dataset.value === state.searchEngine;
    button.classList.toggle("is-active", isActive);
    button.setAttribute("aria-pressed", String(isActive));
  });
  syncHeroSearchBox();
}

function renderToolbar() {
  if (state.section === "nav") {
    return renderNavToolbar();
  }

  if (state.section === "user" || state.section === "login") {
    return "";
  }

  if (state.section === "blog-list") {
    return renderBlogToolbar();
  }

  return renderBlogDetailToolbar();
}

function renderNavToolbar() {
  const activeState = renderActiveState();

  return `
    <div class="toolbar-shell toolbar-shell--nav">
      <div class="toolbar__heading toolbar__heading--compact">
        <h2>网站导航</h2>
      </div>
      <section class="toolbar-panel toolbar-panel--search">
        <label class="search-field">
          <input
            data-role="search"
            name="site-filter"
            aria-label="筛选网站"
            type="search"
            inputmode="search"
            autocomplete="off"
            data-lpignore="true"
            data-1p-ignore
            spellcheck="false"
            placeholder="筛选网站：名称、标签、描述"
          >
        </label>
      </section>
    </div>

    <div class="filter-grid filter-grid--nav filter-stack" data-role="nav-filters">
      ${renderNavFilterRows()}
    </div>

    <div class="toolbar__footer" data-role="nav-active-footer" ${activeState ? "" : "hidden"}>
      <div class="active-state" data-role="nav-active-state">${activeState}</div>
    </div>
  `;
}
function renderNavFilterRows() {
  return `
    <section class="filter-panel filter-row">
      <div class="filter-panel__head">
        <span class="filter-label">视图</span>
      </div>
      <div class="chip-group">${renderViewFilters()}</div>
    </section>

    <section class="filter-panel filter-row">
      <div class="filter-panel__head">
        <span class="filter-label">分类</span>
      </div>
      <div class="chip-group">${renderCategoryFilters()}</div>
    </section>

    <details class="filter-panel nav-tags" ${state.navTagsOpen || state.tag !== "all" ? "open" : ""}>
      <summary>标签筛选 <span>${state.tag === "all" ? "按需展开" : escapeHTML(state.tag)}</span></summary>
      <div class="chip-group chip-group--dense">${renderTagFilters()}</div>
    </details>
  `;
}

function renderNavSearchState() {
  if (state.section !== "nav") {
    render();
    return;
  }

  resetDerivedDataCaches();
  refs.summary.textContent = buildSummary();
  refs.stats.innerHTML = renderNavStats();
  const navFilters = refs.toolbar.querySelector('[data-role="nav-filters"]');
  if (navFilters) {
    navFilters.innerHTML = renderNavFilterRows();
  }
  const activeMarkup = renderActiveState();
  const activeFooter = refs.toolbar.querySelector('[data-role="nav-active-footer"]');
  const activeState = refs.toolbar.querySelector('[data-role="nav-active-state"]');
  if (activeState) {
    activeState.innerHTML = activeMarkup;
  }
  if (activeFooter) {
    activeFooter.hidden = !activeMarkup;
  }
  const navResults = refs.content.querySelector('[data-role="nav-results"]');
  if (navResults) {
    navResults.innerHTML = renderNavResults();
  } else {
    refs.content.innerHTML = renderNavContent();
  }
  syncContentRefs();
  syncRoute();
  updateSeo();
}

function renderBlogSearchState() {
  if (state.section !== "blog-list") {
    render();
    return;
  }

  resetDerivedDataCaches();
  state.blogPage = clampPage(state.blogPage);
  refs.summary.textContent = buildSummary();
  refs.stats.innerHTML = renderBlogStats();
  const tagFilters = refs.toolbar.querySelector('[data-role="blog-tag-filters"]');
  if (tagFilters) {
    tagFilters.innerHTML = renderBlogTagFilters();
  }
  const filteredPosts = getFilteredPosts();
  const activeState = refs.toolbar.querySelector('[data-role="blog-active-state"]');
  if (activeState) {
    activeState.innerHTML = renderBlogActiveState(filteredPosts.length);
  }
  refs.content.innerHTML = renderBlogList();
  syncRoute();
  updateSeo();
}

function renderBlogToolbar() {
  const filteredPosts = getFilteredPosts();

  return `
    <div class="toolbar--blog">
      <div class="toolbar-shell toolbar-shell--blog">
        <div class="toolbar__heading">
          <span class="field-label">BLOG</span>
          <h2>博客搜索与分页</h2>
          <p>像内容工作台一样浏览文章。先搜关键词，再按标签和分页收束阅读范围。</p>
        </div>
        <section class="toolbar-panel toolbar-panel--search">
          <div class="toolbar-panel__head">
            <span class="field-label">搜索文章</span>
            <small>标题、摘要、正文、标签统一检索</small>
          </div>
          <label class="search-field search-field--blog">
            <input
              data-role="blog-search"
              type="search"
              inputmode="search"
              autocomplete="off"
              spellcheck="false"
              placeholder="搜标题、摘要、正文、标签，例如 Cloudflare / GitHub Pages / 工作流"
            >
          </label>
        </section>
      </div>
      <div class="filter-grid filter-grid--blog">
        <section class="toolbar-panel toolbar-panel--filters filter-row">
          <div class="filter-panel__head">
            <span class="filter-label">博客标签</span>
            <small>按主题收束当前页内容</small>
          </div>
          <div class="chip-group chip-group--dense" data-role="blog-tag-filters">${renderBlogTagFilters()}</div>
        </section>
      </div>
      <div class="toolbar__footer">
        <div class="active-state" data-role="blog-active-state">
          ${renderBlogActiveState(filteredPosts.length)}
        </div>
      </div>
    </div>
  `;
}

function renderBlogDetailToolbar() {
  const post = getSelectedPost();

  if (!post) {
    return renderBlogToolbar();
  }

  const pageSource = getPostPageSource(post.id);
  const currentPage = getBlogPageForPost(post.id, pageSource);
  const sourceLabel = pageSource === posts ? "总列表视图" : "当前筛选视图";

  return `
    <div class="toolbar--detail">
      <div class="toolbar__heading">
        <span class="field-label">BLOG POST</span>
        <h2>${escapeHTML(post.title)}</h2>
        <p>${escapeHTML(post.summary)}</p>
      </div>
      <div class="active-state">
        <span class="state-pill">${formatDate(post.publishedAt)}</span>
        <span class="state-pill">${formatPostReadingTime(post)}</span>
        <span class="state-pill">第 ${currentPage} / ${getTotalBlogPages(pageSource)} 页</span>
        <span class="state-pill">${sourceLabel}</span>
        <button type="button" class="inline-reset" data-action="open-command">全站搜 Ctrl + K</button>
      </div>
    </div>
  `;
}
function renderContent() {
  let content;

  if (state.section === "user" || state.section === "login") {
    content = renderUserPage();
  } else if (state.section === "nav") {
    content = renderNavContent();
  } else if (state.section === "blog-list") {
    content = renderBlogList();
  } else {
    content = renderBlogDetail();
  }

  if (state.userSiteModalOpen && state.sync.signedIn && state.section !== "user" && state.section !== "login") {
    content += renderUserSiteModalView({
      state,
      escapeHTML,
      categoryOrder,
      allSites: sites,
    });
  }

  return content;
}

function renderUserPage() {
  const content = renderUserPageView({ state, escapeHTML, getHost, renderSiteCard, categoryOrder, allSites: sites, previewLimit: CATEGORY_PREVIEW_LIMIT });
  return state.section === "user" && state.sync.signedIn ? `${content}${renderCategoryModal(getCurrentCategoryGroups())}` : content;
}

function renderWorkbench() {
  const pendingCount = state.workbenchTodos.filter((item) => !item.done).length;
  const doneCount = state.workbenchTodos.length - pendingCount;
  const favoriteCount = sites.filter((site) => state.favorites.has(site.id)).length;
  const recentCount = state.recent.filter((id) => siteIds.has(id)).length;

  return `
    <section class="workbench">
      <article class="panel workbench-card workbench-card--time">
        <p class="section-head__eyebrow">WORKBENCH</p>
        <div class="workbench-time" data-role="workbench-time">--:--</div>
        <div class="workbench-date" data-role="workbench-date">--</div>
        <div class="workbench-metrics">
          <span class="state-pill">待办 ${pendingCount}</span>
          <span class="state-pill">已完成 ${doneCount}</span>
          <span class="state-pill">收藏 ${favoriteCount}</span>
          <span class="state-pill">最近访问 ${recentCount}</span>
        </div>
      </article>

      <article class="panel workbench-card workbench-card--todo">
        <div class="workbench-card__head">
          <div>
            <p class="section-head__eyebrow">TODAY</p>
            <h2>待办清单</h2>
          </div>
          <span class="section-count">${pendingCount}</span>
        </div>
        <div class="workbench-todo-form">
          <input
            type="text"
            data-role="workbench-todo-input"
            class="workbench-input"
            placeholder="写下当前最重要的一件事"
            value="${escapeHTML(state.workbenchTodoDraft)}"
          >
          <button type="button" class="workbench-button" data-action="add-workbench-todo">添加</button>
        </div>
        <div class="workbench-todo-list">
          ${renderWorkbenchTodoItems()}
        </div>
        <div class="workbench-card__foot">
          <span class="workbench-helper">回车也可以直接添加待办。</span>
          ${doneCount > 0 ? '<button type="button" class="inline-reset" data-action="clear-workbench-done">清理已完成</button>' : ''}
        </div>
      </article>

      <article class="panel workbench-card workbench-card--note">
        <div class="workbench-card__head">
          <div>
            <p class="section-head__eyebrow">SCRATCHPAD</p>
            <h2>快速便签</h2>
          </div>
          <span class="section-count">${state.workbenchNote.trim().length}</span>
        </div>
        <textarea
          class="workbench-note"
          data-role="workbench-note"
          placeholder="记灵感、记临时命令、记今天要查的内容..."
        >${escapeHTML(state.workbenchNote)}</textarea>
        <div class="workbench-card__foot">
          <span class="workbench-helper">只保存在当前浏览器，不会写入项目文件。</span>
        </div>
      </article>

      ${renderSyncCard()}
    </section>
  `;
}

function renderSyncCard() {
  const disabled = state.sync.busy ? "disabled" : "";

  if (!state.sync.enabled) {
    return `
      <article class="panel workbench-card workbench-card--sync">
        <div class="workbench-card__head">
          <div>
            <p class="section-head__eyebrow">SYNC</p>
            <h2>云端同步</h2>
          </div>
          <span class="section-count">本地</span>
        </div>
        <p class="workbench-helper" data-role="sync-status">${escapeHTML(state.sync.message)}</p>
      </article>
    `;
  }

  if (state.sync.signedIn) {
    return `
      <article class="panel workbench-card workbench-card--sync">
        <div class="workbench-card__head">
          <div>
            <p class="section-head__eyebrow">SYNC</p>
            <h2>云端同步</h2>
          </div>
          <span class="section-count">已登录</span>
        </div>
        <div class="sync-account">
          <span>${escapeHTML(state.sync.userEmail || state.sync.email || "Supabase 用户")}</span>
          <span class="state-pill">收藏 ${state.favorites.size}</span>
          <span class="state-pill">待办 ${state.workbenchTodos.length}</span>
        </div>
        <div class="sync-actions">
          <button type="button" class="workbench-button" data-action="sync-now" ${disabled}>立即同步</button>
          <button type="button" class="inline-reset" data-action="sync-sign-out" ${disabled}>退出</button>
        </div>
        <p class="workbench-helper" data-role="sync-status">${escapeHTML(state.sync.message)}</p>
      </article>
    `;
  }

  return `
    <article class="panel workbench-card workbench-card--sync">
      <div class="workbench-card__head">
        <div>
          <p class="section-head__eyebrow">SYNC</p>
          <h2>云端同步</h2>
        </div>
        <span class="section-count">Supabase</span>
      </div>
      <div class="sync-form">
        <input
          type="email"
          data-role="sync-email"
          class="workbench-input"
          placeholder="邮箱"
          autocomplete="email"
          value="${escapeHTML(state.sync.email)}"
          ${disabled}
        >
        <input
          type="password"
          data-role="sync-password"
          class="workbench-input"
          placeholder="密码"
          autocomplete="current-password"
          value="${escapeHTML(state.sync.password)}"
          ${disabled}
        >
      </div>
      <div class="sync-actions">
        <button type="button" class="workbench-button" data-action="sync-sign-in" ${disabled}>登录</button>
        <button type="button" class="inline-reset" data-action="sync-sign-up" ${disabled}>注册</button>
      </div>
      <p class="workbench-helper" data-role="sync-status">${escapeHTML(state.sync.message)}</p>
    </article>
  `;
}
function renderWorkbenchSection() {
  const pendingCount = state.workbenchTodos.filter((item) => !item.done).length;

  return `
    <details class="panel personal-layer personal-layer--compact" data-section-anchor="workbench" ${state.workbenchOpen ? "open" : ""}>
      <summary>个人工作台 <span>${pendingCount ? `${pendingCount} 项待办` : "待办 · 便签 · 云端同步"}</span></summary>
      ${state.workbenchOpen ? renderWorkbench() : ""}
    </details>
  `;
}

function renderNavContent() {
  return `
    <div class="nav-results" data-role="nav-results">${renderNavResults()}</div>
    ${renderWorkbenchSection()}
  `;
}

function renderNavResults() {
  const visibleSites = getVisibleSites();
  const groups = getGroupedSites(visibleSites);

  if (visibleSites.length === 0) {
    return `
      <section class="panel empty-state">
        <h2>没有匹配结果</h2>
        <p>${escapeHTML(getEmptyMessage())}</p>
        <button type="button" class="empty-state__button" data-action="reset-filters">恢复全部站点</button>
      </section>
    `;
  }

  const groupsMarkup = groups
    .map(
      (group) => {
        const previewSites = group.sites.slice(0, CATEGORY_PREVIEW_LIMIT);
        const hasMore = group.sites.length > CATEGORY_PREVIEW_LIMIT;
        return `
        <section class="panel category-block" data-category-anchor="${escapeHTML(group.title)}">
          <div class="section-head">
            <div>
              <p class="section-head__eyebrow">${escapeHTML(group.label)}</p>
              <h2${group.label === "CATEGORY" && isPrivateOnlyCategory(sites, group.title) ? ' class="category-title--private" title="仅包含私密网站"' : ""}>${escapeHTML(group.title)}</h2>
            </div>
            <div class="section-head__actions">
              <span class="section-count">${group.sites.length}</span>
              ${hasMore ? `<button type="button" class="section-more" data-action="open-category-modal" data-value="${escapeHTML(group.title)}">查看更多</button>` : ""}
            </div>
          </div>
          <div class="site-grid">
            ${previewSites.map((site) => renderSiteCard(site)).join("")}
          </div>
        </section>
      `;
      },
    )
    .join("");

  return `${groupsMarkup}${renderCategoryModal(groups)}`;
}

function renderCategoryModal(groups) {
  if (!state.categoryModal.title) {
    return "";
  }

  const group = groups.find((item) => item.title === state.categoryModal.title);
  if (!group) {
    return "";
  }

  const visibleCount = Math.min(state.categoryModal.visibleCount, group.sites.length);
  const visibleSites = group.sites.slice(0, visibleCount);
  const remaining = group.sites.length - visibleCount;
  const inactive = state.userSiteModalOpen || state.categoryRename || state.userSettingsOpen;
  const isPrivateCategory = (state.section === "user" || group.label === "CATEGORY") && isPrivateOnlyCategory(sites, group.title);

  return `
    <div class="category-modal" data-category-title="${escapeHTML(group.title)}" role="dialog" aria-modal="true" aria-labelledby="category-modal-title" ${inactive ? 'inert aria-hidden="true"' : ""}>
      <button type="button" class="category-modal__backdrop" data-action="close-category-modal" aria-label="关闭分类列表"></button>
      <article class="panel category-modal__card">
        <div class="category-modal__head">
          <div>
            <p class="section-head__eyebrow">CATEGORY</p>
            <h2 id="category-modal-title"${isPrivateCategory ? ' class="category-title--private" title="仅包含私密网站"' : ""}>${escapeHTML(group.title)}</h2>
          </div>
          <div class="section-head__actions">
            <span class="section-count">${group.sites.length}</span>
            <button type="button" class="category-modal__close" data-action="close-category-modal" aria-label="关闭分类列表">×</button>
          </div>
        </div>
        <div class="category-modal__body" data-role="category-modal-scroller">
          <div class="site-grid category-modal__grid">
            ${visibleSites.map((site) => renderSiteCard(site)).join("")}
          </div>
          ${remaining > 0 ? `<p class="category-modal__hint">继续向下滚动，加载剩余 ${remaining} 个网站</p>` : ""}
        </div>
      </article>
    </div>
  `;
}

function getCurrentCategoryGroups() {
  if (state.section === "user" && state.sync.signedIn) {
    return getUserSiteGroups(state, state.sync.isAdmin ? sites : state.userSites);
  }
  return state.section === "nav" ? getGroupedSites(getVisibleSites()) : [];
}

function closeCategoryModal() {
  const previousTitle = state.categoryModal.title;
  state.categoryModal.title = "";
  render({ preserveScroll: true });
  requestAnimationFrame(() => {
    [...refs.content.querySelectorAll('button[data-action="open-category-modal"]')]
      .find((button) => button.dataset.value === previousTitle)?.focus({ preventScroll: true });
  });
}

function handleCategoryModalScroll(event) {
  const scroller = event.currentTarget;
  if (!state.categoryModal.title) {
    return;
  }

  const distanceToBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
  if (distanceToBottom > 180) {
    return;
  }

  const group = getCurrentCategoryGroups().find((item) => item.title === state.categoryModal.title);
  if (!group || state.categoryModal.visibleCount >= group.sites.length) {
    return;
  }

  const previousCount = state.categoryModal.visibleCount;
  state.categoryModal.visibleCount = Math.min(previousCount + CATEGORY_MODAL_BATCH_SIZE, group.sites.length);
  const nextSites = group.sites.slice(previousCount, state.categoryModal.visibleCount);
  scroller.querySelector(".category-modal__grid")
    ?.insertAdjacentHTML("beforeend", nextSites.map((site) => renderSiteCard(site)).join(""));

  const remaining = group.sites.length - state.categoryModal.visibleCount;
  const hint = scroller.querySelector(".category-modal__hint");
  if (remaining > 0 && hint) {
    hint.textContent = `继续向下滚动，加载剩余 ${remaining} 个网站`;
  } else {
    hint?.remove();
  }
}
function renderBlogList() {
  if (posts.length === 0) {
    return `
      <section class="panel empty-state">
        <h2>博客还没有内容</h2>
      </section>
    `;
  }

  const filteredPosts = getFilteredPosts();
  if (filteredPosts.length === 0) {
    return `
      <section class="panel empty-state">
        <h2>没有匹配文章</h2>
        <button type="button" class="empty-state__button" data-action="reset-blog-filters">恢复全部文章</button>
      </section>
    `;
  }

  const currentPosts = getCurrentPosts(filteredPosts);
  return `
    <section class="blog-list">
      <div class="blog-grid">
        ${currentPosts.map((post) => renderBlogCard(post)).join("")}
      </div>
      ${renderPagination(filteredPosts)}
    </section>
  `;
}

function renderBlogCard(post) {
  return `
    <article class="panel blog-card">
      <div class="blog-card__meta">
        <span class="blog-card__date">${formatDate(post.publishedAt)}</span>
        <span class="blog-card__reading">${formatPostReadingTime(post)}</span>
      </div>
      <div class="blog-card__body">
        <span class="blog-card__kicker">文章</span>
        <h3>${escapeHTML(post.title)}</h3>
        <p>${escapeHTML(post.summary)}</p>
        <div class="tag-list">
          ${post.tags.map((tag) => `<span class="tag">${escapeHTML(tag)}</span>`).join("")}
        </div>
      </div>
      <div class="blog-card__actions">
        <a class="site-card__link blog-card__button" href="${escapeHTML(getPostHref(post.id))}" data-route-kind="post" data-post-id="${escapeHTML(post.id)}">
          阅读全文
        </a>
      </div>
    </article>
  `;
}

function renderPagination(sourcePosts = getFilteredPosts()) {
  const totalPages = getTotalBlogPages(sourcePosts);

  if (totalPages <= 1) {
    return "";
  }

  const pageButtons = Array.from({ length: totalPages }, (_, index) => index + 1)
    .map(
      (page) => `
        <button
          type="button"
          class="page-button ${page === state.blogPage ? "is-active" : ""}"
          data-action="set-blog-page"
          data-value="${page}"
        >
          ${page}
        </button>
      `,
    )
    .join("");

  return `
    <div class="panel pagination">
      <div class="pagination__summary">
        <strong>分页</strong>
        <span>当前第 ${state.blogPage} 页，共 ${totalPages} 页，命中 ${sourcePosts.length} 篇</span>
      </div>
      <div class="pagination__controls">
        <button
          type="button"
          class="page-button"
          data-action="set-blog-page"
          data-value="${state.blogPage - 1}"
          ${state.blogPage === 1 ? "disabled" : ""}
        >
          上一页
        </button>
        <div class="pagination__numbers">${pageButtons}</div>
        <button
          type="button"
          class="page-button"
          data-action="set-blog-page"
          data-value="${state.blogPage + 1}"
          ${state.blogPage === totalPages ? "disabled" : ""}
        >
          下一页
        </button>
      </div>
    </div>
  `;
}

function renderBlogDetail() {
  const post = getSelectedPost();

  if (!post) {
    return `
      <section class="panel empty-state">
        <h2>文章不存在</h2>
        <a class="empty-state__button" href="${escapeHTML(getHomeHref())}" data-route-kind="home">返回主页</a>
        <a class="empty-state__button" href="${escapeHTML(getBlogListHref())}" data-route-kind="blog-list">返回博客列表</a>
      </section>
    `;
  }

  const pageSource = getPostPageSource(post.id);
  const sourceLabel = pageSource === posts ? "来自博客总列表" : "来自当前筛选列表";
  const { previousPost, nextPost } = getAdjacentPosts(post.id, pageSource);
  const relatedPosts = getRelatedPosts(post.id);
  const hasArticleNav = Boolean(previousPost || nextPost);
  const hasArticleFooter = hasArticleNav || relatedPosts.length > 0;

  return `
    <article class="panel article">
      <div class="article__header">
        <div class="article-back-group">
          <a class="article-back" href="${escapeHTML(getHomeHref())}" data-route-kind="home">返回主页</a>
          <a class="article-back" href="${escapeHTML(getBlogListHref())}" data-route-kind="blog-list">返回博客列表</a>
        </div>
        <div class="article__hero">
          <p class="section-head__eyebrow">BLOG POST</p>
          <div class="article__headline">
            <h2>${escapeHTML(post.title)}</h2>
          </div>
          <div class="article__meta">
            <span>${formatDate(post.publishedAt)}</span>
            <span>${formatPostReadingTime(post)}</span>
            <span>${post.blockCount} 个内容块</span>
            <span>${sourceLabel}</span>
          </div>
          <div class="tag-list">
            ${post.tags.map((tag) => `<span class="tag">${escapeHTML(tag)}</span>`).join("")}
          </div>
        </div>
      </div>
      <div class="article__main">
        <div class="article__body-shell">
          <div class="article__body">
            ${renderPostBody(post)}
          </div>
        </div>
      </div>
      ${
        hasArticleFooter
          ? `
            <div class="article__footer">
              ${
                hasArticleNav
                  ? `
                    <div class="article__nav">
                      ${
                        previousPost
                          ? `
                            <a class="article__nav-link" href="${escapeHTML(getPostHref(previousPost.id))}" data-route-kind="post" data-post-id="${escapeHTML(previousPost.id)}">
                              <span class="article__nav-label">上一篇</span>
                              <strong class="article__nav-title">${escapeHTML(previousPost.title)}</strong>
                            </a>
                          `
                          : '<div class="article__nav-placeholder" aria-hidden="true"></div>'
                      }
                      ${
                        nextPost
                          ? `
                            <a class="article__nav-link article__nav-link--next" href="${escapeHTML(getPostHref(nextPost.id))}" data-route-kind="post" data-post-id="${escapeHTML(nextPost.id)}">
                              <span class="article__nav-label">下一篇</span>
                              <strong class="article__nav-title">${escapeHTML(nextPost.title)}</strong>
                            </a>
                          `
                          : '<div class="article__nav-placeholder" aria-hidden="true"></div>'
                      }
                    </div>
                  `
                  : ""
              }
              ${
                relatedPosts.length > 0
                  ? `
                    <section class="article__related" aria-label="相关文章">
                      <div class="article__related-head">
                        <strong>相关文章</strong>
                        <span>按标签相关度推荐</span>
                      </div>
                      <div class="article__related-list">
                        ${relatedPosts
                          .map(
                            (relatedPost) => `
                              <a
                                class="article__related-card"
                                href="${escapeHTML(getPostHref(relatedPost.id))}"
                                data-route-kind="post"
                                data-post-id="${escapeHTML(relatedPost.id)}"
                              >
                                <span class="article__related-date">${formatDate(relatedPost.publishedAt)}</span>
                                <strong class="article__related-title">${escapeHTML(relatedPost.title)}</strong>
                                <span class="article__related-summary">${escapeHTML(relatedPost.summary)}</span>
                              </a>
                            `,
                          )
                          .join("")}
                      </div>
                    </section>
                  `
                  : ""
              }
            </div>
          `
          : ""
      }
    </article>
  `;
}

function renderSiteCard(site) {
  const isFavorite = state.favorites.has(site.id);
  const iconMarkup = renderIcon(site);
  const host = getHost(site.url);
  const description = escapeHTML(site.description);
  const isUserSite = site.source === "user";
  const siteSource = isUserSite ? "private" : "public";
  const canEditSite = state.section === "user" && state.sync.signedIn && (isUserSite || state.sync.isAdmin);

  return `
    <article class="panel site-card${isUserSite ? " site-card--private" : ""}" data-site-visibility="${siteSource}">
      <div class="site-card__top">
        ${iconMarkup}
        <button
          type="button"
          class="favorite-button ${isFavorite ? "is-active" : ""}"
          data-action="toggle-favorite"
          data-site-id="${escapeHTML(site.id)}"
          aria-label="${isFavorite ? "取消收藏" : "收藏站点"}"
        >
          ${isFavorite ? "已收藏" : "收藏"}
        </button>
        ${canEditSite ? `
          <button
            type="button"
            class="favorite-button"
            data-action="edit-user-site"
            data-site-id="${escapeHTML(site.id)}"
            data-site-source="${siteSource}"
            aria-label="编辑${isUserSite ? "私密" : "公共"}网站 ${escapeHTML(site.name)}"
          >
            编辑
          </button>
          <button
            type="button"
            class="favorite-button"
            data-action="remove-user-site"
            data-site-id="${escapeHTML(site.id)}"
            data-site-source="${siteSource}"
            aria-label="删除${isUserSite ? "私密" : "公共"}网站 ${escapeHTML(site.name)}"
          >
            删除
          </button>
        ` : ""}
      </div>
      <div class="site-card__body">
        <div class="site-card__meta">
          <span class="site-card__category">${escapeHTML(site.category)}</span>
          <span class="site-card__host">${escapeHTML(host)}</span>
        </div>
        <h3>${escapeHTML(site.name)}${isUserSite ? '<span class="site-card__privacy-label">（私密网站）</span>' : ""}</h3>
        <div class="site-card__description">
          <p title="${description}">${description}</p>
        </div>
        <div class="tag-list">
          ${site.tags.map((tag) => `<span class="tag">${escapeHTML(tag)}</span>`).join("")}
        </div>
      </div>
      <div class="site-card__actions${canEditSite ? " site-card__actions--managed" : ""}">
        <a
          class="site-card__link"
          href="${escapeHTML(site.url)}"
          target="_blank"
          rel="noreferrer noopener"
          data-site-id="${escapeHTML(site.id)}"
        >
          打开站点
        </a>
        ${canEditSite ? `<button type="button" class="site-card__pin" data-action="pin-site" data-site-id="${escapeHTML(site.id)}" data-site-source="${siteSource}" aria-label="置顶网站 ${escapeHTML(site.name)}" ${state.sync.busy ? "disabled" : ""}>置顶</button>` : ""}
      </div>
    </article>
  `;
}

function renderCommandPalette() {
  if (!state.commandOpen) {
    return "";
  }

  const { flatResults, markup } = buildCommandResultsMarkup();

  return `
    <div class="command-overlay">
      <button type="button" class="command-overlay__backdrop" data-action="close-command" aria-label="关闭全站搜索"></button>
      <div class="panel command-palette" role="dialog" aria-modal="true" aria-label="全站搜索">
        <div class="command-palette__head">
          <div class="command-search-wrap">
            <span class="command-search__icon">⌘</span>
            <input
              type="search"
              data-role="command-search"
              class="command-search"
              aria-label="搜索网站和文章"
              autocomplete="off"
              spellcheck="false"
              autofocus
              placeholder="搜网站、文章、标签、分类，例如 GPT / Cloudflare / 博客"
            >
          </div>
          <button type="button" class="command-close" data-action="close-command">关闭</button>
        </div>
        <div class="command-palette__meta">
          <span>网站和博客统一入口</span>
          <span class="command-palette__meta-highlight">再按 Ctrl + K 把焦点移到输入框</span>
          <span>↑ ↓ 选择</span>
          <span>Enter 打开</span>
          <span>Esc 关闭</span>
        </div>
        <div class="command-results ${flatResults.length === 0 ? "is-empty" : ""}">
          ${markup}
        </div>
      </div>
    </div>
  `;
}

function buildCommandResultsMarkup() {
  const sections = getCommandSections();
  const flatResults = sections.flatMap((section) => section.items);
  commandResultsCache = flatResults;
  state.commandIndex = flatResults.length === 0 ? 0 : Math.min(state.commandIndex, flatResults.length - 1);

  if (flatResults.length === 0) {
    return {
      flatResults,
      markup: renderCommandEmptyState(),
    };
  }

  let offset = 0;
  const markup = sections
    .map((section) => {
      const sectionMarkup = renderCommandSection(section, offset);
      offset += section.items.length;
      return sectionMarkup;
    })
    .join("");

  return { flatResults, markup };
}
function renderCommandSection(section, startIndex) {
  return `
    <section class="command-group">
      <div class="command-group__head">
        <span>${escapeHTML(section.title)}</span>
        <small>${section.items.length}</small>
      </div>
      <div class="command-group__list">
        ${section.items.map((item, index) => renderCommandItem(item, startIndex + index)).join("")}
      </div>
    </section>
  `;
}

function renderCommandItem(item, absoluteIndex) {
  const isActive = state.commandIndex === absoluteIndex;
  const badgeClass = item.kind === "site" ? "is-site" : item.kind === "post" ? "is-post" : "is-action";

  if (item.kind === "site") {
    const site = siteMap.get(item.id);
    if (!site) {
      return "";
    }

    return `
      <a
        class="command-item ${isActive ? "is-active" : ""}"
        href="${escapeHTML(site.url)}"
        target="_blank"
        rel="noreferrer noopener"
        data-site-id="${escapeHTML(site.id)}"
      >
        <span class="command-item__icon">${renderIcon(site)}</span>
        <div class="command-item__body">
          <div class="command-item__title">
            <strong>${escapeHTML(item.title)}</strong>
            <span>${escapeHTML(item.displayUrl || "")}</span>
          </div>
          <span>${escapeHTML(item.subtitle)}</span>
        </div>
        <span class="command-item__meta">${escapeHTML(item.meta)}</span>
      </a>
    `;
  }

  return `
    <button
      type="button"
      class="command-item ${isActive ? "is-active" : ""}"
      data-action="run-command"
      data-command-kind="${escapeHTML(item.kind)}"
      data-command-id="${escapeHTML(item.id)}"
    >
      <span class="command-item__badge ${badgeClass}">${escapeHTML(item.badge)}</span>
      <div class="command-item__body">
        <strong>${escapeHTML(item.title)}</strong>
        <span>${escapeHTML(item.subtitle)}</span>
      </div>
      <span class="command-item__meta">${escapeHTML(item.meta)}</span>
    </button>
  `;
}

function renderCommandEmptyState() {
  const query = state.commandQuery.trim();

  if (!query) {
    return `
      <div class="command-empty">
        <strong>输入关键词开始搜索。</strong>
      </div>
    `;
  }

  return `
    <div class="command-empty">
      <strong>没有找到“${escapeHTML(query)}”</strong>
      <span>试试站点名、博客标题、标签、分类或别名。</span>
    </div>
  `;
}

function renderIcon(site) {
  const initials = getInitials(site.name);
  const hue = getHue(site.id);
  const iconValue = String(site.icon || "").trim();
  const iconSrc = resolveAsset(iconValue);
  const faviconSrc = getSiteFaviconUrl(site.url);
  const src = iconSrc || faviconSrc;
  const fallbackSrc = iconSrc && iconSrc !== faviconSrc ? faviconSrc : "";

  if (src) {
    return `
      <div class="site-icon">
        <img
          src="${escapeHTML(src)}"
          alt="${escapeHTML(site.name)}"
          loading="lazy"
          decoding="async"
          referrerpolicy="no-referrer"
          ${fallbackSrc ? `data-icon-fallback="${escapeHTML(fallbackSrc)}"` : ""}
          onerror="handleIconError(this)"
        >
        <span class="site-icon__fallback" hidden style="--icon-hue: ${hue};">${escapeHTML(initials)}</span>
      </div>
    `;
  }

  return `
    <div class="site-icon site-icon--fallback" style="--icon-hue: ${hue};">
      <span>${escapeHTML(initials)}</span>
    </div>
  `;
}

function createStatCard(label, value) {
  return `
    <div class="stat-card">
      <span class="stat-card__label">${escapeHTML(label)}</span>
      <strong class="stat-card__value">${escapeHTML(value)}</strong>
    </div>
  `;
}

function renderViewFilters() {
  const recentCount = state.recent.filter((id) => siteIds.has(id)).length;
  const favoriteCount = sites.filter((site) => state.favorites.has(site.id)).length;
  const items = [
    { value: "all", label: "全部", count: sites.length },
    { value: "favorites", label: "收藏", count: favoriteCount },
    { value: "recent", label: "最近访问", count: recentCount },
  ];

  return items.map((item) => renderChip("set-view", item.value, item.label, item.count, state.view === item.value)).join("");
}

function renderCategoryFilters() {
  const counts = new Map(getCategoryCounts().map((entry) => [entry.category, entry.count]));
  const totalVisible = getVisibleSites({ ignoreCategory: true }).length;
  const items = [{ value: "all", label: "全部分类", count: totalVisible }];

  for (const category of sortByPriority(categoryOrder, state.categoryPinOrder, (item) => item)) {
    items.push({
      value: category,
      label: category,
      count: counts.get(category) || 0,
    });
  }

  return items.map((item) => renderChip("set-category", item.value, item.label, item.count, state.category === item.value)).join("");
}

function renderTagFilters() {
  const entries = getTagCounts();
  const items = [{ value: "all", label: "全部标签", count: getVisibleSites({ ignoreTag: true }).length }];

  for (const entry of entries) {
    items.push({
      value: entry.tag,
      label: entry.tag,
      count: entry.count,
    });
  }

  return items
    .filter((item) => item.value === "all" || item.count > 0 || item.value === state.tag)
    .map((item) => renderChip("set-tag", item.value, item.label, item.count, state.tag === item.value))
    .join("");
}

function renderActiveState() {
  const parts = [];

  if (state.view !== "all") {
    parts.push(`<span class="state-pill">${escapeHTML(state.view === "favorites" ? "收藏视图" : "最近访问")}</span>`);
  }
  if (state.category !== "all") {
    parts.push(`<span class="state-pill">${escapeHTML(state.category)}</span>`);
  }
  if (state.tag !== "all") {
    parts.push(`<span class="state-pill">${escapeHTML(state.tag)}</span>`);
  }
  if (state.query) {
    parts.push(`<span class="state-pill">搜索: ${escapeHTML(state.query)}</span>`);
  }

  if (parts.length === 0) {
    return "";
  }

  return `
    ${parts.join("")}
    <button type="button" class="inline-reset" data-action="reset-filters">清空筛选</button>
  `;
}

function renderBlogTagFilters() {
  const entries = getBlogTagCounts();
  const items = [{ value: "all", label: "全部标签", count: getFilteredPosts({ ignoreTag: true }).length }];

  for (const entry of entries) {
    items.push({
      value: entry.tag,
      label: entry.tag,
      count: entry.count,
    });
  }

  return items
    .filter((item) => item.value === "all" || item.count > 0 || item.value === state.blogTag)
    .map((item) => renderChip("set-blog-tag", item.value, item.label, item.count, state.blogTag === item.value))
    .join("");
}

function renderBlogActiveState(count) {
  const parts = [
    `<span class="state-pill">共 ${posts.length} 篇文章</span>`,
    `<span class="state-pill">命中 ${count} 篇</span>`,
    `<span class="state-pill">第 ${state.blogPage} / ${getTotalBlogPages(getFilteredPosts())} 页</span>`,
  ];

  if (state.blogTag !== "all") {
    parts.push(`<span class="state-pill">标签: ${escapeHTML(state.blogTag)}</span>`);
  }
  if (state.blogQuery) {
    parts.push(`<span class="state-pill">搜索: ${escapeHTML(state.blogQuery)}</span>`);
  }

  if (!state.blogQuery && state.blogTag === "all") {
    return parts.join("");
  }

  return `
    ${parts.join("")}
    <button type="button" class="inline-reset" data-action="reset-blog-filters">清空博客筛选</button>
  `;
}

function renderChip(action, value, label, count, isActive) {
  return `
    <button
      type="button"
      class="chip ${isActive ? "is-active" : ""}"
      data-action="${escapeHTML(action)}"
      data-value="${escapeHTML(value)}"
    >
      <span>${escapeHTML(label)}</span>
      <small>${escapeHTML(String(count))}</small>
    </button>
  `;
}

function resetDerivedDataCaches() {
  visibleSitesCache.clear();
  filteredPostsCache.clear();
}

function getVisibleSites(options = {}) {
  const viewSnapshot = state.view === "favorites"
    ? [...state.favorites].join("\u001e")
    : state.view === "recent"
      ? state.recent.join("\u001e")
      : "";
  const cacheKey = [
    state.view,
    state.query,
    options.ignoreCategory ? "*" : state.category,
    options.ignoreTag ? "*" : state.tag,
    viewSnapshot,
  ].join("\u001f");
  if (visibleSitesCache.has(cacheKey)) {
    return visibleSitesCache.get(cacheKey);
  }

  const baseSites = getViewScopedSites();
  const visibleSites = baseSites.filter((site) => {
    if (!options.ignoreCategory && state.category !== "all" && site.category !== state.category) {
      return false;
    }

    if (!options.ignoreTag && state.tag !== "all" && !site.tags.includes(state.tag)) {
      return false;
    }

    if (!matchesSiteQuery(site, state.query)) {
      return false;
    }

    return true;
  });

  visibleSitesCache.set(cacheKey, visibleSites);
  return visibleSites;
}

function getFilteredPosts(options = {}) {
  const cacheKey = [
    state.blogQuery,
    options.ignoreTag ? "*" : state.blogTag,
  ].join("\u001f");
  if (filteredPostsCache.has(cacheKey)) {
    return filteredPostsCache.get(cacheKey);
  }

  const filteredPosts = posts.filter((post) => {
    if (!options.ignoreTag && state.blogTag !== "all" && !post.tags.includes(state.blogTag)) {
      return false;
    }

    if (!matchesPostQuery(post, state.blogQuery)) {
      return false;
    }

    return true;
  });

  filteredPostsCache.set(cacheKey, filteredPosts);
  return filteredPosts;
}

function getPostPageSource(postId) {
  const filteredPosts = getFilteredPosts();
  return filteredPosts.some((post) => post.id === postId) ? filteredPosts : posts;
}

function getThemePresetId(value) {
  return themeMap.has(value) ? value : DEFAULT_THEME_PRESET;
}

function getThemeId(value) {
  return VALID_THEMES.has(value) ? value : DEFAULT_THEME;
}

function getThemePresetIndex(value) {
  const themeId = getThemePresetId(value);
  const index = themes.findIndex((theme) => theme.id === themeId);
  return index >= 0 ? index : 0;
}

function getThemePreset() {
  return themeMap.get(getThemePresetId(state.themePreset)) || themeMap.get(DEFAULT_THEME_PRESET) || themes[0];
}

function getThemeShelfThemes() {
  return themes;
}

function getShowcaseTheme() {
  const shelfThemes = getThemeShelfThemes();

  if (shelfThemes.length === 0) {
    return null;
  }

  const index = ((state.themeShowcaseIndex % shelfThemes.length) + shelfThemes.length) % shelfThemes.length;
  return shelfThemes[index];
}

function renderPostBody(post) {
  if (post.contentHtml) {
    return post.contentHtml;
  }

  return normalizePostMarkdown(post.content)
    .split(/\n\s*\n/g)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map((paragraph) => `<p>${escapeHTML(paragraph)}</p>`)
    .join("");
}

function renderPostToc(post) {
  if (!Array.isArray(post.toc) || post.toc.length === 0) {
    return "";
  }

  return `
    <nav class="article__side-card article__toc" aria-label="文章目录">
      <div class="article__side-head article__toc-head">
        <strong>目录</strong>
        <span>${post.toc.length} 个小节</span>
      </div>
      <div class="article__toc-list">
        ${post.toc
          .map(
            (item) => `
              <button
                type="button"
                class="article__toc-link article__toc-link--depth-${item.depth} ${state.activeHeadingId === item.id ? "is-active" : ""}"
                data-action="jump-heading"
                data-value="${escapeHTML(item.id)}"
              >
                ${escapeHTML(item.text)}
              </button>
            `,
          )
          .join("")}
      </div>
    </nav>
  `;
}

async function copyCurrentPostLink() {
  const post = getSelectedPost();
  if (!post) {
    return;
  }

  const url = new URL(getPostHref(post.id), window.location.origin).toString();
  await navigator.clipboard.writeText(url);
  setTransientStatus("文章链接已复制。");
}

function setTransientStatus(text) {
  const statusNode = root.querySelector('[data-role="summary"]');
  if (!statusNode) {
    return;
  }

  const original = statusNode.textContent;
  statusNode.textContent = text;
  window.setTimeout(() => {
    if (statusNode.textContent === text) {
      statusNode.textContent = original;
    }
  }, 1800);
}

function handleScroll() {
  if (state.section !== "blog-detail" || articleScrollFrame) {
    return;
  }

  articleScrollFrame = requestAnimationFrame(() => {
    articleScrollFrame = 0;
    if (state.section !== "blog-detail") {
      return;
    }

    const previousHeadingId = state.activeHeadingId;
    syncActiveHeading();
    if (state.activeHeadingId !== previousHeadingId) {
      syncActiveTocLink();
    }
  });
}

function syncActiveHeading() {
  const post = getSelectedPost();
  if (!post || !Array.isArray(post.toc) || post.toc.length === 0) {
    state.activeHeadingId = "";
    return;
  }

  const headings = post.toc
    .map((item) => ({
      id: item.id,
      element: document.getElementById(item.id),
    }))
    .filter((item) => item.element);

  if (headings.length === 0) {
    state.activeHeadingId = "";
    return;
  }

  const triggerTop = 156;
  let activeId = headings[0].id;

  for (const heading of headings) {
    const top = heading.element.getBoundingClientRect().top;
    if (top <= triggerTop) {
      activeId = heading.id;
      continue;
    }
    break;
  }

  state.activeHeadingId = activeId;
}

function syncActiveTocLink() {
  const links = refs.content?.querySelectorAll(".article__toc-link");
  if (!links || links.length === 0) {
    return;
  }

  let activeLink = null;
  links.forEach((link) => {
    const isActive = link.dataset.value === state.activeHeadingId;
    link.classList.toggle("is-active", isActive);
    if (isActive) {
      activeLink = link;
    }
  });

  activeLink?.scrollIntoView({ block: "nearest" });
}

function getMarkdownBlockCount(content) {
  return normalizePostMarkdown(content)
    .split(/\n\s*\n/g)
    .map((block) => block.trim())
    .filter(Boolean)
    .length;
}

function normalizePostMarkdown(value) {
  return String(value || "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .trim();
}

function getViewScopedSites() {
  if (state.view === "favorites") {
    return sites.filter((site) => state.favorites.has(site.id));
  }

  if (state.view === "recent") {
    return state.recent.map((id) => siteMap.get(id)).filter(Boolean);
  }

  return sites;
}

function getCategoryCounts() {
  const scopedSites = getVisibleSites({ ignoreCategory: true });
  const counts = new Map();

  for (const site of scopedSites) {
    counts.set(site.category, (counts.get(site.category) || 0) + 1);
  }

  return categoryOrder.map((category) => ({
    category,
    count: counts.get(category) || 0,
  }));
}

function getTagCounts() {
  const scopedSites = getVisibleSites({ ignoreTag: true });
  const counts = new Map();

  for (const site of scopedSites) {
    for (const tag of site.tags) {
      counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  }

  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((left, right) => left.tag.localeCompare(right.tag, "zh-CN"));
}

function getBlogTagCounts() {
  const scopedPosts = getFilteredPosts({ ignoreTag: true });
  const counts = new Map();

  for (const post of scopedPosts) {
    for (const tag of post.tags) {
      counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  }

  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((left, right) => left.tag.localeCompare(right.tag, "zh-CN"));
}

function getGroupedSites(visibleSites) {
  if (state.view === "recent") {
    return [
      {
        label: "LAST OPENED",
        title: "最近访问",
        sites: visibleSites,
      },
    ];
  }

  const grouped = categoryOrder
    .map((category) => ({
      label: "CATEGORY",
      title: category,
      sites: sortByPriority(visibleSites.filter((site) => site.category === category), state.sitePinOrder, getSitePriorityKey),
    }))
    .filter((group) => group.sites.length > 0);

  if (state.category !== "all") {
    return grouped.filter((group) => group.title === state.category);
  }

  return sortByPriority(grouped, state.categoryPinOrder, (group) => group.title);
}

function getCommandPaletteDeps() {
  return {
    state,
    sites,
    posts,
    siteMap,
    getSiteSearchScore,
    getPostSearchScore,
    commandResultLimit: COMMAND_RESULT_LIMIT,
    getHost,
    formatShortDate,
  };
}

function getCommandSections() {
  return getCommandSectionsState(getCommandPaletteDeps());
}

function runCommandResult(result) {
  executeCommandResult(result, {
    ...getCommandPaletteDeps(),
    trackRecent,
    closeCommandPalette,
    render,
    getPostHref,
    resetNavFilters,
  });
}

function openCommandPalette({ activationDelay = 0 } = {}) {
  commandTouchActivationAt = performance.now() + Math.max(0, activationDelay);
  openCommandPaletteState(state);
}

function closeCommandPalette() {
  clearCommandFocusRetry();
  commandResultsCache = [];
  commandTouchActivationAt = 0;
  closeCommandPaletteState(state);
}

function openPost(postId) {
  if (!postMap.has(postId)) {
    return;
  }

  const pageSource = getPostPageSource(postId);
  state.selectedPostId = postId;
  state.blogPage = getBlogPageForPost(postId, pageSource);
  state.section = "blog-detail";
  state.nextRouteMode = "push";
  state.pendingScrollTop = true;
}

function getBlogPageForPost(postId, sourcePosts = posts) {
  const postIndex = sourcePosts.findIndex((post) => post.id === postId);
  if (postIndex < 0) {
    return 1;
  }

  return Math.floor(postIndex / state.postsPerPage) + 1;
}

function getHost(url) {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function buildSummary() {
  if (state.section === "user" || state.section === "login") {
    return "";
  }

  if (state.section === "blog-list") {
    return "";
  }

  if (state.section === "blog-detail") {
    const post = getSelectedPost();
    return post ? post.summary : "当前文章不存在，你可以返回博客列表重新选择。";
  }

  return "";
}

function getEmptyMessage() {
  if (state.view === "favorites") {
    return "收藏列表为空。";
  }

  if (state.view === "recent") {
    return "最近访问暂无记录。";
  }

  return "没有匹配站点。";
}

function getTotalBlogPages(sourcePosts = getFilteredPosts()) {
  return Math.max(1, Math.ceil(sourcePosts.length / state.postsPerPage));
}

function clampPage(value, totalPages = getTotalBlogPages()) {
  if (!Number.isFinite(value)) {
    return 1;
  }

  return Math.min(Math.max(1, value), totalPages);
}

function getCurrentPosts(sourcePosts = getFilteredPosts()) {
  const start = (state.blogPage - 1) * state.postsPerPage;
  return sourcePosts.slice(start, start + state.postsPerPage);
}

function getSelectedPost() {
  return postMap.get(state.selectedPostId) || posts[0] || null;
}

function isSectionActive(value) {
  if (value === "blog-list") {
    return state.section === "blog-list" || state.section === "blog-detail";
  }

  if (value === "user") {
    return state.section === "user" || state.section === "login";
  }

  return state.section === value;
}

function getSectionId(value) {
  if (value === "blog-list" || value === "user" || value === "login") {
    return value;
  }

  return "nav";
}

function resetNavFilters() {
  state.query = "";
  state.category = "all";
  state.tag = "all";
  state.view = "all";
}

function resetBlogFilters() {
  state.blogQuery = "";
  state.blogTag = "all";
  state.blogPage = 1;
}

function toggleFavorite(siteId) {
  if (!siteIds.has(siteId)) {
    return;
  }

  if (state.favorites.has(siteId)) {
    state.favorites.delete(siteId);
  } else {
    state.favorites.add(siteId);
  }

  saveFavorites();
}

function trackRecent(siteId) {
  if (!siteIds.has(siteId)) {
    return;
  }

  state.recent = [siteId, ...state.recent.filter((id) => id !== siteId)].slice(0, RECENT_HISTORY_LIMIT);
  saveRecent();
}

function getSearchEngineId(value) {
  return selectSearchEngine(searchEngines, value).id;
}

function getActiveSearchEngine() {
  return selectSearchEngine(searchEngines, state.searchEngine);
}

function submitEngineSearch() {
  const query = state.engineQuery.trim();
  if (!query) {
    refs.engineSearchInput?.focus();
    return;
  }

  const engine = getActiveSearchEngine();
  window.open(buildSearchUrl(engine, query), "_blank", "noopener,noreferrer");
}

function renderWorkbenchTodoItems() {
  if (state.workbenchTodos.length === 0) {
    return '<div class="workbench-empty">还没有待办。</div>';
  }

  return state.workbenchTodos
    .map(
      (item) => `
        <div class="todo-item ${item.done ? "is-done" : ""}">
          <button
            type="button"
            class="todo-toggle ${item.done ? "is-done" : ""}"
            data-action="toggle-workbench-todo"
            data-value="${escapeHTML(item.id)}"
            aria-label="${item.done ? "标记为未完成" : "标记为已完成"}"
          >
            ${item.done ? "✓" : ""}
          </button>
          <div class="todo-copy">
            <strong>${escapeHTML(item.text)}</strong>
          </div>
          <button
            type="button"
            class="todo-remove"
            data-action="remove-workbench-todo"
            data-value="${escapeHTML(item.id)}"
            aria-label="删除待办"
          >
            删除
          </button>
        </div>
      `,
    )
    .join("");
}
function addWorkbenchTodo() {
  const text = state.workbenchTodoDraft.trim();
  if (!text) {
    return false;
  }

  state.workbenchTodos = [
    { id: `todo-${Date.now()}`, text, done: false },
    ...state.workbenchTodos,
  ].slice(0, 12);
  state.workbenchTodoDraft = "";
  saveWorkbenchTodos();
  return true;
}

function toggleWorkbenchTodo(todoId) {
  state.workbenchTodos = state.workbenchTodos.map((item) => (
    item.id === todoId ? { ...item, done: !item.done } : item
  ));
  saveWorkbenchTodos();
}

function removeWorkbenchTodo(todoId) {
  state.workbenchTodos = state.workbenchTodos.filter((item) => item.id !== todoId);
  saveWorkbenchTodos();
}

function clearCompletedWorkbenchTodos() {
  state.workbenchTodos = state.workbenchTodos.filter((item) => !item.done);
  saveWorkbenchTodos();
}

function saveFavorites() {
  localStorage.setItem(STORAGE_KEYS.favorites, JSON.stringify([...state.favorites]));
  markPersonalDataChanged();
}

function saveRecent() {
  localStorage.setItem(STORAGE_KEYS.recent, JSON.stringify(state.recent));
  markPersonalDataChanged();
}

function saveWorkbenchNote() {
  localStorage.setItem(STORAGE_KEYS.workbenchNote, state.workbenchNote);
  markPersonalDataChanged();
}

function saveWorkbenchTodos() {
  localStorage.setItem(STORAGE_KEYS.workbenchTodos, JSON.stringify(state.workbenchTodos));
  markPersonalDataChanged();
}

function markPersonalDataChanged() {
  localStorage.setItem(STORAGE_KEYS.personalUpdatedAt, new Date().toISOString());
  persistCurrentPersonalDataAccount();
  queueRemotePersonalSave();
}

function queueRemotePersonalSave() {
  if (!state.sync.enabled || !state.sync.signedIn) {
    return;
  }

  window.clearTimeout(state.sync.saveTimer);
  state.sync.saveTimer = window.setTimeout(() => {
    state.sync.saveTimer = 0;
    saveRemotePersonalData().catch((error) => {
      setSyncMessage(`同步失败：${getErrorMessage(error)}`);
    });
  }, REMOTE_SAVE_DEBOUNCE_MS);
}

function handleVisibilityChange() {
  if (document.visibilityState === "hidden") {
    flushPendingRemotePersonalSave();
    return;
  }

  state.now = Date.now();
  syncWorkbenchClock();
  loadRemoteSearchEngines();
  loadGlobalOrderPins();
  resumeSignedInSession("页面已恢复，用户站点已更新。", "页面已恢复，但暂时无法连接云端");
}

function handleNetworkOnline() {
  loadRemotePublicSites({ force: true });
  loadRemoteSearchEngines();
  loadGlobalOrderPins();
  resumeSignedInSession("网络已恢复，用户站点已更新。", "网络已恢复，但暂时无法连接云端");
}

function resumeSignedInSession(successMessage, failurePrefix) {
  if (!state.sync.enabled || !state.sync.signedIn) {
    return Promise.resolve();
  }

  if (syncResumePromise) {
    return syncResumePromise;
  }

  syncResumePromise = (async () => {
    try {
      await ensureActiveSyncSession();
    } catch (error) {
      handleSessionRefreshFailure(error, failurePrefix);
      return;
    }

    try {
      void refreshAdminRole();
      await loadRemoteUserSites();
      void loadPersonalOrderPins();
      render();
      setSyncMessage(successMessage);
    } catch (error) {
      setSyncMessage(`${failurePrefix}，已保留用户站点缓存：${getErrorMessage(error)}`);
    }
  })().finally(() => {
    syncResumePromise = null;
  });

  return syncResumePromise;
}

function flushPendingRemotePersonalSave() {
  if (!state.sync.enabled || !state.sync.signedIn || !state.sync.saveTimer) {
    return;
  }

  window.clearTimeout(state.sync.saveTimer);
  state.sync.saveTimer = 0;
  saveRemotePersonalData({ keepalive: true }).catch(() => {});
}

async function syncPersonalDataNow() {
  if (!state.sync.enabled || !state.sync.signedIn || state.sync.busy) {
    return;
  }

  window.clearTimeout(state.sync.saveTimer);
  setSyncBusy(true, "正在同步...");

  try {
    await ensureActiveSyncSession();
    await mergeRemotePersonalData();
    setSyncMessage("已同步到 Supabase。");
  } catch (error) {
    setSyncMessage(`同步失败：${getErrorMessage(error)}`);
  } finally {
    setSyncBusy(false);
  }
}

async function signInSyncAccount() {
  await submitSyncAuth("sign-in");
}

async function signUpSyncAccount() {
  await submitSyncAuth("sign-up");
}

async function submitSyncAuth(mode) {
  if (!state.sync.enabled || state.sync.busy) {
    return;
  }

  const email = state.sync.email.trim();
  const password = state.sync.password;

  if (!email || !password) {
    setSyncMessage("请输入邮箱和密码。");
    return;
  }

  state.sync.authMode = mode;
  setSyncBusy(true, mode === "sign-up" ? "正在创建账号..." : "正在验证账号...");

  try {
    const session = mode === "sign-up"
      ? await requestSupabaseAuth("/auth/v1/signup", { email, password })
      : await requestSupabaseAuth("/auth/v1/token?grant_type=password", { email, password });

    if (!getAuthAccessToken(session) && mode === "sign-up") {
      const existingSession = await trySignInExistingAccount(email, password);
      if (existingSession?.handled) {
        return;
      }

      if (getAuthAccessToken(existingSession)) {
        await completeSyncSignIn(existingSession, "这个邮箱已经注册过，已为你直接登录并同步。");
        return;
      }
    }

    if (!getAuthAccessToken(session)) {
      setSyncMessage(getAuthPendingMessage(mode, session));
      return;
    }

    await completeSyncSignIn(session, "已登录并同步。");
  } catch (error) {
    setSyncMessage(`${mode === "sign-up" ? "注册" : "登录"}失败：${getAuthErrorMessage(mode, error)}`);
  } finally {
    state.sync.authMode = "";
    setSyncBusy(false, "", { rerender: true });
  }
}

async function completeSyncSignIn(session, message) {
  applySyncSession(session);
  restoreLocalAccountData(state.sync.userId);
  persistSyncSession();
  state.sync.password = "";
  void refreshAdminRole();
  try {
    await mergeRemotePersonalData();
    setSyncMessage(message);
  } catch (error) {
    setSyncMessage(`已登录，但同步失败：${getErrorMessage(error)}`);
  }
  state.section = "user";
  state.userSettingsOpen = false;
  state.nextRouteMode = "replace";
}

async function trySignInExistingAccount(email, password) {
  try {
    return await requestSupabaseAuth("/auth/v1/token?grant_type=password", { email, password });
  } catch (error) {
    if (isEmailNotConfirmedError(error)) {
      setSyncMessage("这个邮箱已经注册过，但还没有完成邮箱确认。请先去邮箱确认，再回来登录。");
      return { handled: true };
    }

    if (isInvalidLoginError(error)) {
      setSyncMessage("这个邮箱可能已经注册过，但密码不正确。请改用登录，或换一个邮箱注册。");
      return { handled: true };
    }

    return null;
  }
}

async function sendPasswordResetEmail() {
  if (!state.sync.enabled || state.sync.busy) {
    return;
  }

  const email = state.sync.email.trim();
  if (!email) {
    setSyncMessage("请先填写要找回密码的邮箱。");
    return;
  }

  const redirectTo = `${window.location.origin}${window.location.pathname}?section=user`;
  setSyncBusy(true, "正在发送重置密码邮件...");

  try {
    await requestSupabaseAuth(`/auth/v1/recover?redirect_to=${encodeURIComponent(redirectTo)}`, { email });
    setSyncMessage("密码重置邮件已发送。请到邮箱点击链接，然后回到这里设置新密码。");
  } catch (error) {
    setSyncMessage(`发送失败：${getErrorMessage(error)}`);
  } finally {
    setSyncBusy(false, "", { rerender: true });
  }
}

async function updateSyncPassword() {
  if (!state.sync.enabled || state.sync.busy) {
    return;
  }

  const newPassword = state.sync.newPassword;
  const confirmPassword = state.sync.confirmPassword;
  const isRecovery = state.sync.authMode === "recovery";

  if (!state.sync.signedIn || !state.sync.accessToken) {
    setSyncMessage("请先登录，或通过密码重置邮件进入后再设置新密码。");
    return;
  }

  if (!isRecovery && !state.sync.currentPassword) {
    setSyncMessage("请输入当前密码。");
    return;
  }

  if (!newPassword || newPassword.length < 6) {
    setSyncMessage("新密码至少需要 6 位。");
    return;
  }

  if (newPassword !== confirmPassword) {
    setSyncMessage("两次输入的新密码不一致。");
    return;
  }

  setSyncBusy(true, "正在更新密码...");

  try {
    if (!isRecovery) {
      const session = await requestSupabaseAuth("/auth/v1/token?grant_type=password", {
        email: state.sync.userEmail,
        password: state.sync.currentPassword,
      });
      applySyncSession(session);
      persistSyncSession();
    } else {
      await ensureActiveSyncSession();
    }

    await requestSupabaseRest("/auth/v1/user", {
      method: "PUT",
      body: JSON.stringify({ password: newPassword }),
    });

    state.sync.currentPassword = "";
    state.sync.newPassword = "";
    state.sync.confirmPassword = "";
    state.sync.authMode = "";
    setSyncMessage("密码已更新。下次登录请使用新密码。");
  } catch (error) {
    setSyncMessage(`密码更新失败：${getErrorMessage(error)}`);
  } finally {
    setSyncBusy(false, "", { rerender: true });
  }
}

function signOutSyncAccount() {
  const accessToken = state.sync.accessToken;
  const userId = state.sync.userId;
  const pendingSnapshot = state.sync.saveTimer ? getPersonalDataSnapshot() : null;
  window.clearTimeout(state.sync.saveTimer);
  state.sync.saveTimer = 0;
  window.clearTimeout(syncSessionRefreshTimer);
  syncSessionRefreshTimer = 0;
  removeSyncSession(localStorage, STORAGE_KEYS.syncSession);
  adminRoleLookupGeneration += 1;
  userSessionGeneration += 1;
  state.sync.isAdmin = false;
  state.sync.adminCheck = "idle";
  state.userSites = [];
  personalOrderPins = [];
  updateOrderPriorities();
  resetUserSiteDraft();
  state.categoryModal.title = "";
  state.categoryRename = null;
  state.userSettingsOpen = false;
  rebuildSiteIndexes();
  state.sync.signedIn = false;
  state.sync.userEmail = "";
  state.sync.userId = "";
  state.sync.accessToken = "";
  state.sync.refreshToken = "";
  state.sync.expiresAt = 0;
  state.sync.password = "";
  state.sync.currentPassword = "";
  state.sync.newPassword = "";
  state.sync.confirmPassword = "";
  state.sync.message = "已退出云端同步，本机数据仍保留。";
  state.section = "login";
  state.nextRouteMode = "replace";
  render();

  if (pendingSnapshot && accessToken && userId) {
    requestSupabaseRestApi(SUPABASE_CONFIG, "/rest/v1/nav_user_state?on_conflict=user_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates" },
      keepalive: true,
      body: JSON.stringify({
        user_id: userId,
        payload: pendingSnapshot,
        updated_at: new Date().toISOString(),
      }),
    }, accessToken).catch(() => {});
  }

  revokeSupabaseSession(SUPABASE_CONFIG, accessToken).catch(() => {});
}

async function handlePasswordRecoveryRedirect() {
  if (!state.sync.enabled) {
    const hadPendingRecovery = state.passwordRecoveryPending;
    state.passwordRecoveryPending = false;
    if (hadPendingRecovery) {
      state.section = "login";
      window.history.replaceState(null, "", `${window.location.pathname}?section=login`);
      render();
    }
    return false;
  }

  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  if (hash.get("type") !== "recovery" || !hash.get("access_token")) {
    const hadPendingRecovery = state.passwordRecoveryPending;
    state.passwordRecoveryPending = false;
    if (hadPendingRecovery) {
      state.section = "login";
      window.history.replaceState(null, "", `${window.location.pathname}?section=login`);
      render();
    }
    return false;
  }

  const accessToken = hash.get("access_token") || "";
  const refreshToken = hash.get("refresh_token") || "";
  const expiresIn = Number(hash.get("expires_in")) || 3600;

  try {
    state.sync.accessToken = accessToken;
    const user = await requestSupabaseRestApi(SUPABASE_CONFIG, "/auth/v1/user", {
      method: "GET",
    }, accessToken);

    applySyncSession({
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_in: expiresIn,
      user,
    });
    restoreLocalAccountData(state.sync.userId);
    state.sync.email = state.sync.userEmail;
    state.sync.authMode = "recovery";
    state.userSettingsOpen = true;
    persistSyncSession();
    void refreshAdminRole();
    let recoveryMessage = "已通过重置链接验证，请设置新密码。";
    try {
      await mergeRemotePersonalData();
    } catch (error) {
      recoveryMessage = `已通过重置链接验证，请设置新密码。云端数据暂未加载：${getErrorMessage(error)}`;
    }
    state.passwordRecoveryPending = false;
    window.history.replaceState(null, "", `${window.location.pathname}?section=user`);
    state.section = "user";
    setSyncMessage(recoveryMessage);
    render();
    return true;
  } catch (error) {
    setSyncMessage(`重置链接验证失败：${getErrorMessage(error)}`);
    state.section = "login";
    state.userSettingsOpen = false;
    state.passwordRecoveryPending = false;
    window.history.replaceState(null, "", `${window.location.pathname}?section=login`);
    render();
    return true;
  }
}

async function restoreSyncSession() {
  if (!state.sync.enabled) {
    return;
  }

  const session = loadSyncSession();
  if (!session?.accessToken || !session?.refreshToken || !session?.userId) {
    if (state.section === "user") {
      state.section = "login";
      state.nextRouteMode = "replace";
      render();
    }
    return;
  }

  state.sync.signedIn = true;
  state.sync.userEmail = session.userEmail || session.email || "";
  state.sync.email = state.sync.userEmail;
  state.sync.userId = session.userId;
  state.sync.accessToken = session.accessToken;
  state.sync.refreshToken = session.refreshToken;
  state.sync.expiresAt = session.expiresAt || 0;
  if (state.section === "login") {
    state.section = "user";
    state.nextRouteMode = "replace";
  }
  const cachedUserSites = restoreLocalAccountData(state.sync.userId);
  setSyncMessage(cachedUserSites ? "已从本机缓存恢复账号数据，正在连接云端数据库..." : "正在恢复同步会话...");
  render();

  try {
    if (isSyncSessionExpired()) {
      await refreshSyncSession();
    } else {
      scheduleSyncSessionRefresh();
    }
  } catch (error) {
    handleSessionRefreshFailure(error, "登录续期失败");
    return;
  }

  try {
    void refreshAdminRole();
    await mergeRemotePersonalData();
    render();
    setSyncMessage("已连接云端数据库并恢复账号数据。");
  } catch (error) {
    setSyncMessage(`数据库连接失败，已保留本机缓存：${getErrorMessage(error)}`);
  }
}

function loadSyncSession() {
  return loadStoredSyncSession(localStorage, STORAGE_KEYS.syncSession);
}

function hasStoredSyncSession() {
  const session = loadSyncSession();
  return Boolean(session?.accessToken && session?.refreshToken && session?.userId);
}

function applySyncSession(session) {
  const previousUserId = state.sync.userId;
  const next = normalizeSyncSession(session, {
    email: state.sync.email,
    userId: state.sync.userId,
    refreshToken: state.sync.refreshToken,
    expiresAt: state.sync.expiresAt,
  });
  if (previousUserId !== next.userId) {
    adminRoleLookupGeneration += 1;
    userSessionGeneration += 1;
    state.sync.isAdmin = false;
    state.sync.adminCheck = "idle";
  }
  Object.assign(state.sync, next);
}

async function refreshAdminRole() {
  if (!state.sync.signedIn || !state.sync.userId) return;
  const userId = state.sync.userId;
  const generation = ++adminRoleLookupGeneration;
  state.sync.adminCheck = "checking";
  try {
    const signal = globalThis.AbortSignal?.timeout?.(8000);
    const rows = await requestSupabaseRest(`/rest/v1/admin_users?user_id=eq.${encodeURIComponent(userId)}&select=user_id`, { signal });
    if (generation !== adminRoleLookupGeneration || !state.sync.signedIn || state.sync.userId !== userId) return;
    if (!Array.isArray(rows)) throw new Error("管理员权限响应格式无效。");
    state.sync.isAdmin = rows.some((row) => row.user_id === userId);
    state.sync.adminCheck = "ready";
  } catch {
    if (generation !== adminRoleLookupGeneration || !state.sync.signedIn || state.sync.userId !== userId) return;
    state.sync.isAdmin = false;
    state.sync.adminCheck = "error";
  }
  if (state.section === "user") render({ preserveScroll: true });
}

function persistSyncSession() {
  persistStoredSyncSession(localStorage, STORAGE_KEYS.syncSession, state.sync);
  scheduleSyncSessionRefresh();
}

async function refreshSyncSession() {
  if (syncSessionRefreshPromise) {
    return syncSessionRefreshPromise;
  }

  const refreshToken = state.sync.refreshToken;
  const refreshPromise = (async () => {
    const session = await requestSupabaseAuth("/auth/v1/token?grant_type=refresh_token", {
      refresh_token: refreshToken,
    });

    if (!state.sync.signedIn || state.sync.refreshToken !== refreshToken) {
      return;
    }

    applySyncSession(session);
    persistSyncSession();
  })();

  syncSessionRefreshPromise = refreshPromise;

  try {
    await refreshPromise;
  } finally {
    if (syncSessionRefreshPromise === refreshPromise) {
      syncSessionRefreshPromise = null;
    }
  }
}

function scheduleSyncSessionRefresh(delayOverride = null) {
  window.clearTimeout(syncSessionRefreshTimer);
  syncSessionRefreshTimer = 0;

  if (!state.sync.enabled || !state.sync.signedIn || !state.sync.refreshToken) {
    return;
  }

  const delay = Number.isFinite(delayOverride)
    ? Math.max(1_000, delayOverride)
    : Math.max(1_000, state.sync.expiresAt - Date.now() - SESSION_REFRESH_AHEAD_MS);

  syncSessionRefreshTimer = window.setTimeout(() => {
    syncSessionRefreshTimer = 0;
    refreshSyncSession().catch((error) => {
      handleSessionRefreshFailure(error, "自动续期失败");
    });
  }, delay);
}

function handleSessionRefreshFailure(error, prefix) {
  if (isPermanentSessionRefreshError(error)) {
    signOutSyncAccount();
    setSyncMessage(`登录已失效，请重新登录：${getErrorMessage(error)}`);
    return;
  }

  scheduleSyncSessionRefresh(SESSION_REFRESH_RETRY_MS);
  setSyncMessage(`${prefix}，已保留本机登录和用户站点缓存，稍后自动重试：${getErrorMessage(error)}`);
}

async function ensureActiveSyncSession() {
  if (isSyncSessionExpired()) {
    await refreshSyncSession();
  }
}

function isSyncSessionExpired() {
  return !state.sync.expiresAt || Date.now() >= state.sync.expiresAt - 60_000;
}

async function mergeRemotePersonalData() {
  const remote = await loadRemotePersonalData();
  await loadRemoteUserSites();
  void loadPersonalOrderPins();
  const localSnapshot = getPersonalDataSnapshot();

  if (!remote) {
    await saveRemotePersonalData();
    return;
  }

  const merged = mergePersonalData(localSnapshot, remote.payload || {});
  applyPersonalDataSnapshot(merged);
  await saveRemotePersonalData();
  render();
}

async function loadRemotePublicSites({ retryIndex = 0, force = false } = {}) {
  if (!state.sync.enabled || publicSitesLoading) {
    return;
  }

  if (force) {
    window.clearTimeout(publicSitesRetryTimer);
    publicSitesRetryTimer = 0;
  }

  publicSitesLoading = true;
  const startedGeneration = siteMutationGeneration;

  try {
    const rows = await requestSupabaseRest(
      "/rest/v1/public_sites?select=id,name,url,category,tags,icon,description,aliases,sort_order,created_at,updated_at&order=created_at.desc",
      { auth: false },
    );
    const remoteSites = normalizePublicSiteRows(rows, normalizeRemotePublicSite);
    if (startedGeneration !== siteMutationGeneration) {
      scheduleRemotePublicSitesRetry(0);
      return;
    }
    if (!remoteSites) {
      throw new Error("公共站点响应格式无效。");
    }

    window.clearTimeout(publicSitesRetryTimer);
    publicSitesRetryTimer = 0;
    publicSitesLoaded = true;
    const unchanged = hasSamePublicSites(publicSites, remoteSites);
    publicSites = remoteSites;
    persistCachedPublicSites();
    if (unchanged) {
      return;
    }
    rebuildSiteIndexes();
    render();
  } catch {
    if (!publicSitesLoaded) {
      publicSites = [...defaultSites];
      rebuildSiteIndexes();
    }

    scheduleRemotePublicSitesRetry(retryIndex);
  } finally {
    publicSitesLoading = false;
  }
}

async function loadRemoteSearchEngines() {
  if (!SUPABASE_CONFIG.enabled || searchEnginesLoading) return;
  searchEnginesLoading = true;
  try {
    const rows = await requestSupabaseRest(
      "/rest/v1/search_engine_settings?id=eq.main&select=engines,revision",
      { auth: false },
    );
    const next = Array.isArray(rows) && rows.length === 1 ? normalizeSearchEngines(rows[0].engines) : null;
    if (!next) return;
    searchEngines = next;
    state.searchEngine = getSearchEngineId(state.searchEngine);
    try { localStorage.setItem(STORAGE_KEYS.searchEngines, JSON.stringify(next)); } catch { /* Use this session's copy. */ }
    const chips = refs.heroSearch?.querySelector(".hero-search-panel__engines");
    if (chips) {
      chips.innerHTML = renderSearchEngineChips();
      syncHeroSearchBox();
    }
  } catch {
    // Keep the last valid cached or bundled configuration when the service is unavailable.
  } finally {
    searchEnginesLoading = false;
  }
}

function scheduleRemotePublicSitesRetry(retryIndex) {
  if (publicSitesRetryTimer || retryIndex >= REMOTE_PUBLIC_SITES_RETRY_DELAYS.length) {
    return;
  }

  publicSitesRetryTimer = window.setTimeout(() => {
    publicSitesRetryTimer = 0;
    loadRemotePublicSites({ retryIndex: retryIndex + 1 });
  }, REMOTE_PUBLIC_SITES_RETRY_DELAYS[retryIndex]);
}

async function loadRemoteUserSites() {
  const userId = state.sync.userId;
  const startedGeneration = siteMutationGeneration;
  const startedSession = userSessionGeneration;
  const rows = await requestSupabaseRest(
    `/rest/v1/user_sites?user_id=eq.${encodeURIComponent(userId)}&select=id,name,url,category,tags,aliases,icon,description,created_at,updated_at&order=created_at.desc`,
  );
  if (!state.sync.signedIn || state.sync.userId !== userId || startedSession !== userSessionGeneration || startedGeneration !== siteMutationGeneration) return;
  state.userSites = Array.isArray(rows) ? rows.map(normalizeRemoteUserSite).filter(Boolean) : [];
  persistCachedUserSites();
  rebuildSiteIndexes();
}

async function loadRemotePersonalData() {
  const rows = await requestSupabaseRest(
    `/rest/v1/nav_user_state?user_id=eq.${encodeURIComponent(state.sync.userId)}&select=payload,updated_at`,
  );
  return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
}

function getPersonalOrderCacheKey(userId) {
  return `${STORAGE_KEYS.personalOrderPinsPrefix}${encodeURIComponent(String(userId || ""))}`;
}

function loadCachedOrderPins(key, scope, userId = "") {
  try {
    return normalizeOrderPins(JSON.parse(localStorage.getItem(key) || "[]"), scope, userId);
  } catch {
    return [];
  }
}

function saveCachedOrderPins(key, pins) {
  try { localStorage.setItem(key, JSON.stringify(pins)); } catch { /* Keep the current session's order. */ }
}

function updateOrderPriorities() {
  const next = getOrderPriorities(globalOrderPins, personalOrderPins);
  const changed = JSON.stringify(state.sitePinOrder) !== JSON.stringify(next.sites)
    || JSON.stringify(state.categoryPinOrder) !== JSON.stringify(next.categories);
  state.sitePinOrder = next.sites;
  state.categoryPinOrder = next.categories;
  return changed;
}

async function loadGlobalOrderPins() {
  if (!state.sync.enabled) return;
  const startedGeneration = orderMutationGeneration;
  const requestGeneration = ++globalOrderLoadGeneration;
  try {
    const rows = await requestSupabaseRest(
      "/rest/v1/navigation_order_pins?scope=eq.global&select=scope,owner_id,item_type,item_key,pinned_at&order=pinned_at.desc",
      { auth: false },
    );
    if (requestGeneration !== globalOrderLoadGeneration) return;
    if (!Array.isArray(rows)) throw new Error("排序数据格式无效。");
    const next = normalizeOrderPins(rows, "global");
    globalOrderPins = startedGeneration === orderMutationGeneration ? next : mergeOrderPins(globalOrderPins, next);
    saveCachedOrderPins(STORAGE_KEYS.globalOrderPins, globalOrderPins);
    if (updateOrderPriorities()) render({ preserveScroll: true });
  } catch {
    // The last cached public order remains available while offline.
  }
}

async function loadPersonalOrderPins() {
  if (!state.sync.enabled || !state.sync.signedIn || !state.sync.userId) return;
  const userId = state.sync.userId;
  const startedSession = userSessionGeneration;
  const startedGeneration = orderMutationGeneration;
  const requestGeneration = ++personalOrderLoadGeneration;
  try {
    const rows = await requestSupabaseRest(
      `/rest/v1/navigation_order_pins?scope=eq.personal&owner_id=eq.${encodeURIComponent(userId)}&select=scope,owner_id,item_type,item_key,pinned_at&order=pinned_at.desc`,
    );
    if (!state.sync.signedIn || state.sync.userId !== userId || startedSession !== userSessionGeneration || requestGeneration !== personalOrderLoadGeneration) return;
    if (!Array.isArray(rows)) throw new Error("排序数据格式无效。");
    const next = normalizeOrderPins(rows, "personal", userId);
    personalOrderPins = startedGeneration === orderMutationGeneration ? next : mergeOrderPins(personalOrderPins, next);
    saveCachedOrderPins(getPersonalOrderCacheKey(userId), personalOrderPins);
    if (updateOrderPriorities()) render({ preserveScroll: true });
  } catch {
    // Keep this account's cached order when the network is unavailable.
  }
}

function refreshOrderPinsAfterSiteChange() {
  orderMutationGeneration += 1;
  void loadGlobalOrderPins();
  void loadPersonalOrderPins();
}

async function pinCategory(category) {
  if (!state.sync.signedIn || state.sync.busy || state.section !== "user") return;
  const managedSites = state.sync.isAdmin ? sites : state.userSites;
  if (!getCategorySites(managedSites, category).length) return;
  const scope = state.sync.isAdmin && publicSites.some((site) => site.category === category) ? "global" : "personal";
  await promoteNavigationItem(scope, "category", category);
}

async function pinSite(siteId, source, inCategoryModal) {
  if (!state.sync.signedIn || state.sync.busy || state.section !== "user") return;
  const site = getManagedSite(siteId, source);
  if (!site) return;
  await promoteNavigationItem(source === "public" ? "global" : "personal", "site", site.id, inCategoryModal);
}

async function saveNavigationPromotion(scope, itemType, key) {
  const userId = state.sync.userId;
  const sessionGeneration = userSessionGeneration;
  const row = await requestSupabaseRest("/rest/v1/rpc/promote_navigation_item", {
    method: "POST",
    body: JSON.stringify({ p_scope: scope, p_item_type: itemType, p_item_key: key }),
  });
  if (!state.sync.signedIn || state.sync.userId !== userId || userSessionGeneration !== sessionGeneration) return false;
  const normalized = normalizeOrderPins([row], scope, userId);
  if (normalized.length !== 1 || normalized[0].item_type !== itemType || normalized[0].item_key !== key) {
    throw new Error("无法确认排序结果，请刷新后重试。");
  }
  orderMutationGeneration += 1;
  if (scope === "global") {
    globalOrderPins = mergeOrderPins(globalOrderPins, normalized);
    saveCachedOrderPins(STORAGE_KEYS.globalOrderPins, globalOrderPins);
  } else {
    personalOrderPins = mergeOrderPins(personalOrderPins, normalized);
    saveCachedOrderPins(getPersonalOrderCacheKey(userId), personalOrderPins);
  }
  updateOrderPriorities();
  if (scope === "global") void loadGlobalOrderPins();
  else void loadPersonalOrderPins();
  return true;
}

async function promoteNavigationItem(scope, itemType, key, inCategoryModal = false) {
  let succeeded = false;
  setSyncBusy(true, itemType === "site" ? "正在调整网站顺序..." : "正在调整分类顺序...", { preserveScroll: true });
  try {
    if (!await saveNavigationPromotion(scope, itemType, key)) return;
    setSyncMessage(itemType === "site" ? "网站已移至分类最前。" : `“${key}”分类已移至最前。`);
    succeeded = true;
  } catch (error) {
    const message = getErrorMessage(error);
    setSyncMessage(`未能确认排序结果：${message}${message.includes("刷新") ? "" : " 请刷新后查看。"}`);
  } finally {
    setSyncBusy(false, "", { preserveScroll: true });
    if (succeeded && inCategoryModal && refs.categoryModalScroller) refs.categoryModalScroller.scrollTop = 0;
    if (succeeded && itemType === "category") {
      requestAnimationFrame(() => {
        const button = [...refs.content.querySelectorAll('button[data-action="pin-category"]')].find((item) => item.dataset.value === key);
        button?.scrollIntoView({ block: "nearest", behavior: "smooth" });
        button?.focus({ preventScroll: true });
      });
    }
  }
}

async function saveRemotePersonalData({ keepalive = false } = {}) {
  if (!state.sync.accessToken || !state.sync.userId) {
    return;
  }

  await requestSupabaseRest("/rest/v1/nav_user_state?on_conflict=user_id", {
    method: "POST",
    headers: {
      Prefer: "resolution=merge-duplicates",
    },
    keepalive,
    body: JSON.stringify({
      user_id: state.sync.userId,
      payload: getPersonalDataSnapshot(),
      updated_at: new Date().toISOString(),
    }),
  });
}

function getPersonalDataSnapshot() {
  return createPersonalDataSnapshot(state, siteIds, RECENT_HISTORY_LIMIT);
}

function getRawPersonalDataSnapshot() {
  return {
    favorites: [...state.favorites],
    recent: [...state.recent].slice(0, RECENT_HISTORY_LIMIT),
    workbenchNote: state.workbenchNote,
    workbenchTodos: state.workbenchTodos.map((item) => ({ ...item })),
  };
}

function restoreLocalAccountData(userId) {
  const account = switchPersonalDataAccount(localStorage, {
    ownerKey: STORAGE_KEYS.personalOwner,
    cacheKeyPrefix: STORAGE_KEYS.personalAccountPrefix,
    userId,
    currentSnapshot: getRawPersonalDataSnapshot(),
  });
  const cachedUserSites = loadCachedUserSites(userId);
  personalOrderPins = loadCachedOrderPins(getPersonalOrderCacheKey(userId), "personal", userId);
  updateOrderPriorities();
  state.userSites = cachedUserSites || [];
  rebuildSiteIndexes();

  if (account.changed) {
    applyPersonalDataSnapshot(account.snapshot || {
      favorites: [],
      recent: [],
      workbenchNote: "",
      workbenchTodos: [],
    });
  } else {
    persistCurrentPersonalDataAccount();
  }

  return cachedUserSites;
}

function persistCurrentPersonalDataAccount() {
  const ownerId = loadStoredText(STORAGE_KEYS.personalOwner);
  if (!ownerId) {
    return;
  }

  persistPersonalDataAccount(
    localStorage,
    STORAGE_KEYS.personalAccountPrefix,
    ownerId,
    getRawPersonalDataSnapshot(),
  );
}

async function addUserSite() {
  if (!state.sync.signedIn || state.sync.busy) {
    setSyncMessage("请先登录云端同步。");
    return;
  }

  const site = preserveUnchangedSiteFields(normalizeUserSiteDraft(state.userSiteDraft), state.userSiteDraft, state.userSiteEditingOriginal);
  if (!site) {
    setSyncMessage("请填写站点名称、有效链接和分类。");
    return;
  }

  const visibility = state.userSiteDraft.visibility === "public" ? "public" : "private";
  if (visibility === "public" && !state.sync.isAdmin) {
    setSyncMessage("只有管理员可以添加或修改公共网站。");
    return;
  }

  if (state.userSiteEditingId) {
    await updateUserSite(state.userSiteEditingId, site);
    return;
  }

  const userId = state.sync.userId;
  const sessionGeneration = userSessionGeneration;
  setSyncBusy(true, "正在添加网站...", { preserveScroll: true });

  try {
    const savedSite = {
      ...site,
      id: `user-site-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      ...(visibility === "private" ? { user_id: userId } : {}),
    };
    const rows = await requestSupabaseRest(`/rest/v1/${visibility === "public" ? "public_sites" : "user_sites"}`, {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(savedSite),
    });
    if (!state.sync.signedIn || state.sync.userId !== userId || userSessionGeneration !== sessionGeneration) return;
    if (!Array.isArray(rows) || rows.length !== 1) throw new Error("无法确认保存结果，请刷新网站列表后再试。");
    applyManagedSiteChange("", visibility, rows[0]);
    resetUserSiteDraft();
    const label = visibility === "public" ? "公共网站" : "私密网站";
    setSyncMessage(`${label}已添加，正在调整顺序...`);
    try {
      if (!await saveNavigationPromotion(visibility === "public" ? "global" : "personal", "site", savedSite.id)) return;
      setSyncMessage(`${label}已添加并排在分类最前。`);
    } catch {
      if (state.sync.signedIn && state.sync.userId === userId && userSessionGeneration === sessionGeneration) {
        setSyncMessage(`${label}已添加，但自动置顶未确认，可查看顺序或点击“置顶”重试。`);
      }
    }
  } catch (error) {
    setSyncMessage(`添加失败：${getErrorMessage(error)}`);
  } finally {
    setSyncBusy(false, "", { preserveScroll: true });
  }
}

async function updateUserSite(siteId, site) {
  const source = state.userSiteEditingSource;
  const original = getManagedSite(siteId, source);
  if (!state.sync.signedIn || state.sync.busy || !original) {
    return;
  }

  const target = state.userSiteDraft.visibility === "public" ? "public" : "private";
  if ((source === "public" || target === "public") && !state.sync.isAdmin) {
    setSyncMessage("只有管理员可以修改公共网站。");
    return;
  }
  const expectedUpdatedAt = state.userSiteEditingUpdatedAt;
  if (!expectedUpdatedAt) {
    setSyncMessage("网站数据尚未同步，请关闭表单并刷新后重试。");
    return;
  }

  const userId = state.sync.userId;
  setSyncBusy(true, "正在保存网站...", { preserveScroll: true });

  try {
    let row;
    if (source !== target) {
      row = await requestSupabaseRest("/rest/v1/rpc/move_site_visibility", {
        method: "POST",
        body: JSON.stringify({
          p_site_id: siteId, p_from_visibility: source, p_to_visibility: target,
          p_expected_updated_at: expectedUpdatedAt, p_site: site,
        }),
      });
    } else {
      const table = source === "public" ? "public_sites" : "user_sites";
      const rows = await requestSupabaseRest(`/rest/v1/${table}?id=eq.${encodeURIComponent(siteId)}&updated_at=eq.${encodeURIComponent(expectedUpdatedAt)}`, {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({ ...site, updated_at: new Date().toISOString() }),
      });
      if (!Array.isArray(rows) || rows.length !== 1) throw new Error("网站已被修改或删除，请刷新后重试。");
      row = rows[0];
    }
    if (!state.sync.signedIn || state.sync.userId !== userId) return;
    applyManagedSiteChange(source, target, row);
    resetUserSiteDraft();
    setSyncMessage(target === "public" ? "公共网站已更新。" : "私密网站已更新。");
  } catch (error) {
    setSyncMessage(`保存失败：${getErrorMessage(error)}`);
  } finally {
    setSyncBusy(false, "", { preserveScroll: true });
  }
}

function startEditingUserSite(siteId, source) {
  const site = getManagedSite(siteId, source);
  if (!site || state.sync.busy) {
    return;
  }

  state.userSiteEditingId = site.id;
  state.userSiteEditingSource = source;
  state.userSiteEditingUpdatedAt = site.updatedAt || "";
  state.userSiteEditingOriginal = { ...site, tags: [...(site.tags || [])], aliases: [...(site.aliases || [])] };
  state.userSiteModalOpen = true;
  state.userSettingsOpen = false;
  state.userSiteDraft = {
    name: site.name,
    url: site.url,
    icon: site.icon || "",
    category: site.category,
    tags: Array.isArray(site.tags) ? site.tags.join("，") : "",
    aliases: Array.isArray(site.aliases) ? site.aliases.join("，") : "",
    description: getEditableUserSiteDescription(site.description),
    visibility: source,
  };
  setSyncMessage(site.updatedAt ? "编辑后保存修改。" : "网站数据尚未同步，请关闭表单并刷新后重试。");
  render({ preserveScroll: true, focusSelector: '[data-user-site-field="url"]' });
}

function cancelEditingUserSite() {
  resetUserSiteDraft();
  setSyncMessage("已取消编辑。");
  render({ preserveScroll: true });
}

function openAddUserSiteModal() {
  resetUserSiteDraft();
  state.categoryRename = null;
  state.userSiteModalOpen = true;
  state.userSettingsOpen = false;
  setSyncMessage("填写网址后可一键识别站点信息。");
  render({ preserveScroll: true, focusSelector: '[data-user-site-field="url"]' });
}

function appendUserSiteDraftTag(tag) {
  const normalizedTag = String(tag || "").trim();
  if (!normalizedTag) {
    return;
  }

  const tags = state.userSiteDraft.tags
    .split(/[,，、\s]+/g)
    .map((item) => item.trim())
    .filter(Boolean);
  const hasTag = tags.some((item) => item.toLocaleLowerCase() === normalizedTag.toLocaleLowerCase());
  state.userSiteDraft.tags = (hasTag ? tags : [...tags, normalizedTag]).join("，");
}

function identifyUserSiteFromUrl() {
  const url = normalizeUserInputUrl(state.userSiteDraft.url);
  if (!url) {
    setSyncMessage("请先填写有效网址。");
    render();
    return;
  }

  const parsedUrl = new URL(url);
  const matchedSite = findKnownSiteByUrl(parsedUrl.href, state.userSiteEditingId);
  state.userSiteDraft.url = parsedUrl.href;

  if (matchedSite) {
    state.userSiteDraft.name = matchedSite.name || state.userSiteDraft.name;
    state.userSiteDraft.icon = matchedSite.icon || state.userSiteDraft.icon;
    state.userSiteDraft.category = matchedSite.category || state.userSiteDraft.category;
    state.userSiteDraft.tags = Array.isArray(matchedSite.tags) ? matchedSite.tags.join("，") : state.userSiteDraft.tags;
    state.userSiteDraft.description = matchedSite.description || "";
    setSyncMessage("已从前台站点库识别并填充信息。");
    render();
    return;
  }

  state.userSiteDraft.name = inferNameFromHost(parsedUrl.hostname);
  state.userSiteDraft.icon = `${parsedUrl.origin}/favicon.ico`;
  setSyncMessage("已根据网址填充站点名和图标建议。");
  render();
}

function findKnownSiteByUrl(url, editingSiteId = "") {
  const normalizedUrl = normalizeUserInputUrl(url);
  const host = getComparableHost(normalizedUrl);
  return sites.find((site) => {
    if (site.id === editingSiteId) {
      return false;
    }

    const siteUrl = normalizeUserInputUrl(site.url);
    return siteUrl === normalizedUrl || getComparableHost(siteUrl) === host;
  });
}

function getComparableHost(value) {
  try {
    return new URL(value).hostname.replace(/^www\./i, "").toLocaleLowerCase();
  } catch {
    return "";
  }
}

function normalizeUserInputUrl(value) {
  try {
    const rawValue = String(value || "").trim();
    if (!rawValue) {
      return "";
    }

    const url = new URL(/^https?:\/\//i.test(rawValue) ? rawValue : `https://${rawValue}`);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

function inferNameFromHost(hostname) {
  const hostParts = String(hostname || "").replace(/^www\./i, "").split(".");
  return hostParts[0] || hostname;
}

function getEditableUserSiteDescription(description) {
  const value = String(description || "").trim();
  return value === "我的自定义站点" ? "" : value;
}

function resetUserSiteDraft() {
  state.userSiteEditingId = "";
  state.userSiteEditingSource = "";
  state.userSiteEditingUpdatedAt = "";
  state.userSiteEditingOriginal = null;
  state.userSiteModalOpen = false;
  state.userSiteDraft = { name: "", url: "", icon: "", category: "", tags: "", aliases: "", description: "", visibility: "private" };
}

function getManagedSite(siteId, source) {
  if (source === "private") return state.userSites.find((site) => site.id === siteId);
  if (source === "public" && state.sync.isAdmin) return publicSites.find((site) => site.id === siteId);
  return null;
}

function applyManagedSiteChange(source, target, row) {
  const normalized = target === "public" ? normalizeRemotePublicSite(row) : normalizeRemoteUserSite(row);
  if (!normalized) throw new Error("网站已保存，但返回的数据无效，请刷新列表。");
  siteMutationGeneration += 1;
  if (source === "private" || target === "private") state.userSites = state.userSites.filter((site) => site.id !== normalized.id);
  if (source === "public" || target === "public") publicSites = publicSites.filter((site) => site.id !== normalized.id);
  if (target === "public") { publicSites.unshift(normalized); publicSitesLoaded = true; }
  else state.userSites.unshift(normalized);
  if (source === "public" || target === "public") persistCachedPublicSites();
  if (source === "private" || target === "private") persistCachedUserSites();
  rebuildSiteIndexes();
  refreshOrderPinsAfterSiteChange();
}

function openCategoryRename(category) {
  if (!state.sync.signedIn || state.sync.busy) return;
  const managedSites = state.sync.isAdmin ? sites : state.userSites;
  if (!getCategorySites(managedSites, category).length) return;
  state.categoryRename = { original: category, name: category };
  state.userSiteModalOpen = false;
  state.userSettingsOpen = false;
  setSyncMessage("输入新名称或选择已有分类后保存。");
  render({ preserveScroll: true, focusSelector: '[data-role="category-rename-name"]' });
}

function cancelCategoryRename() {
  if (state.sync.busy) return;
  state.categoryRename = null;
  setSyncMessage("已取消分类改名。");
  render({ preserveScroll: true });
}

async function saveCategoryRename() {
  if (!state.sync.signedIn || state.sync.busy || !state.categoryRename) return;
  const { original } = state.categoryRename;
  const name = state.categoryRename.name.trim();
  if (!name || name === original) {
    setSyncMessage("请输入不同的分类名称，或选择已有分类。");
    return;
  }
  const candidates = getCategorySites(state.sync.isAdmin ? sites : state.userSites, original);
  if (!candidates.length || candidates.some((site) => !site.updatedAt)) {
    setSyncMessage("网站数据尚未同步，请刷新后重试。");
    return;
  }
  const sourceOf = (site) => site.source === "user" ? "private" : "public";
  const keyOf = (source, id) => JSON.stringify([source, id]);
  const expected = new Set(candidates.map((site) => keyOf(sourceOf(site), site.id)));
  if (expected.size !== candidates.length) {
    setSyncMessage("分类中存在重复网站，请刷新后重试。");
    return;
  }

  const userId = state.sync.userId;
  setSyncBusy(true, "正在修改分类...", { preserveScroll: true });
  try {
    const rows = await requestSupabaseRest("/rest/v1/rpc/rename_site_category", {
      method: "POST",
      body: JSON.stringify({
        p_category: original,
        p_new_category: name,
        p_expected_sites: candidates.map((site) => ({ id: site.id, source: sourceOf(site), updated_at: site.updatedAt })),
      }),
    });
    if (!state.sync.signedIn || state.sync.userId !== userId) return;
    const changes = new Map();
    if (!Array.isArray(rows) || rows.length !== expected.size) throw new Error("无法确认更新结果，请刷新后检查分类。");
    for (const entry of rows) {
      const source = entry?.source;
      const site = source === "public" ? normalizeRemotePublicSite(entry.site) : source === "private" ? normalizeRemoteUserSite(entry.site) : null;
      const key = site && keyOf(source, site.id);
      if (!site || site.category !== name || !expected.delete(key)) throw new Error("无法确认更新结果，请刷新后检查分类。");
      changes.set(key, site);
    }
    if (expected.size) throw new Error("无法确认更新结果，请刷新后检查分类。");
    siteMutationGeneration += 1;
    publicSites = publicSites.map((site) => changes.get(keyOf("public", site.id)) || site);
    state.userSites = state.userSites.map((site) => changes.get(keyOf("private", site.id)) || site);
    persistCachedPublicSites();
    persistCachedUserSites();
    rebuildSiteIndexes();
    refreshOrderPinsAfterSiteChange();
    if (state.userSiteCategory === original) state.userSiteCategory = name;
    state.categoryRename = null;
    setSyncMessage(`已将 ${rows.length} 个网站的分类从“${original}”改为“${name}”。`);
  } catch (error) {
    const message = getErrorMessage(error);
    setSyncMessage(`分类改名未能确认：${message}${message.includes("刷新") ? "" : " 请刷新后检查分类。"}`);
  } finally {
    setSyncBusy(false, "", { preserveScroll: true });
  }
}

async function setCategoryVisibility(category, target) {
  if (!state.sync.signedIn || !state.sync.isAdmin || state.sync.busy || !["public", "private"].includes(target)) return;
  const candidates = getCategoryVisibilityCandidates(sites, category, target);
  if (!candidates.length) return;
  if (candidates.some((site) => !site.updatedAt)) {
    setSyncMessage("网站数据尚未同步，请刷新后重试。");
    return;
  }

  const targetLabel = target === "public" ? "公共" : "私密";
  const consequence = target === "public" ? "设置后所有访客都可以看到这些网站。" : "设置后这些网站只有你能看到。";
  if (!window.confirm(`将“${category}”分类中的 ${candidates.length} 个网站设为${targetLabel}？\n${consequence}\n整类都会处理，包括当前搜索结果中未显示的网站。`)) return;

  const userId = state.sync.userId;
  setSyncBusy(true, `正在将“${category}”分类设为${targetLabel}...`, { preserveScroll: true });
  try {
    const rows = await requestSupabaseRest("/rest/v1/rpc/move_category_site_visibility", {
      method: "POST",
      body: JSON.stringify({
        p_category: category,
        p_to_visibility: target,
        p_expected_sites: candidates.map((site) => ({ id: site.id, updated_at: site.updatedAt })),
      }),
    });
    if (!state.sync.signedIn || state.sync.userId !== userId) return;
    const normalized = Array.isArray(rows) ? rows.map(target === "public" ? normalizeRemotePublicSite : normalizeRemoteUserSite) : [];
    const expectedIds = new Set(candidates.map((site) => site.id));
    if (normalized.length !== expectedIds.size || normalized.some((site) => !site || !expectedIds.delete(site.id)) || expectedIds.size) {
      throw new Error("无法确认更新结果，请刷新后检查网站状态。");
    }
    const changedIds = new Set(normalized.map((site) => site.id));
    siteMutationGeneration += 1;
    publicSites = publicSites.filter((site) => !changedIds.has(site.id));
    state.userSites = state.userSites.filter((site) => !changedIds.has(site.id));
    if (target === "public") publicSites.unshift(...normalized);
    else state.userSites.unshift(...normalized);
    publicSitesLoaded = true;
    persistCachedPublicSites();
    persistCachedUserSites();
    rebuildSiteIndexes();
    refreshOrderPinsAfterSiteChange();
    setSyncMessage(`已将“${category}”分类中的 ${normalized.length} 个网站设为${targetLabel}。`);
  } catch (error) {
    const message = getErrorMessage(error);
    setSyncMessage(`批量切换未能确认：${message}${message.includes("刷新") ? "" : " 请刷新后检查网站状态。"}`);
  } finally {
    setSyncBusy(false, "", { preserveScroll: true });
  }
}

async function removeUserSite(siteId, source) {
  const target = getManagedSite(siteId, source);
  if (!state.sync.signedIn || state.sync.busy || !target) {
    return;
  }

  if (!target.updatedAt) {
    setSyncMessage("网站数据尚未同步，请刷新后重试。");
    return;
  }
  const prompt = source === "public" ? `确定删除公共网站“${target.name}”？删除后所有访客都无法看到它。` : `确定删除私密网站“${target.name}”？`;
  if (!window.confirm(prompt)) return;

  const userId = state.sync.userId;
  setSyncBusy(true, "正在删除网站...", { preserveScroll: true });

  try {
    const table = source === "public" ? "public_sites" : "user_sites";
    const rows = await requestSupabaseRest(`/rest/v1/${table}?id=eq.${encodeURIComponent(siteId)}&updated_at=eq.${encodeURIComponent(target.updatedAt)}`, {
      method: "DELETE",
      headers: { Prefer: "return=representation" },
    });
    if (!state.sync.signedIn || state.sync.userId !== userId) return;
    if (!Array.isArray(rows) || rows.length !== 1) throw new Error("网站已被修改或删除，请刷新后重试。");
    siteMutationGeneration += 1;
    if (source === "public") { publicSites = publicSites.filter((site) => site.id !== siteId); persistCachedPublicSites(); }
    else { state.userSites = state.userSites.filter((site) => site.id !== siteId); persistCachedUserSites(); }
    if (state.userSiteEditingId === siteId) {
      resetUserSiteDraft();
    }
    state.favorites.delete(siteId);
    state.recent = state.recent.filter((id) => id !== siteId);
    rebuildSiteIndexes();
    refreshOrderPinsAfterSiteChange();
    saveFavorites();
    saveRecent();
    setSyncMessage(source === "public" ? "公共网站已删除。" : "私密网站已删除。");
  } catch (error) {
    setSyncMessage(`删除失败：${getErrorMessage(error)}`);
  } finally {
    setSyncBusy(false, "", { preserveScroll: true });
  }
}

function rebuildSiteIndexes() {
  sites = mergeSitesBySubmittedAt(state.userSites, publicSites);
  categoryOrder = [...new Set(sites.map((site) => site.category))];
  siteIds = new Set(sites.map((site) => site.id));
  siteMap = new Map(sites.map((site) => [site.id, site]));
  resetDerivedDataCaches();
}

function normalizeRemotePublicSite(site) {
  const normalized = normalizeRemoteUserSite(site);
  if (!normalized) {
    return null;
  }

  return {
    ...normalized,
    source: "public",
  };
}

function mergePersonalData(localSnapshot, remotePayload) {
  return mergePersonalDataState(localSnapshot, remotePayload, siteIds, RECENT_HISTORY_LIMIT);
}

function applyPersonalDataSnapshot(snapshot) {
  const data = normalizePersonalData(snapshot, siteIds, RECENT_HISTORY_LIMIT);
  state.favorites = new Set(data.favorites);
  state.recent = data.recent;
  state.workbenchNote = data.workbenchNote;
  state.workbenchTodos = data.workbenchTodos;

  localStorage.setItem(STORAGE_KEYS.favorites, JSON.stringify(data.favorites));
  localStorage.setItem(STORAGE_KEYS.recent, JSON.stringify(data.recent));
  localStorage.setItem(STORAGE_KEYS.workbenchNote, data.workbenchNote);
  localStorage.setItem(STORAGE_KEYS.workbenchTodos, JSON.stringify(data.workbenchTodos));
  localStorage.setItem(STORAGE_KEYS.personalUpdatedAt, new Date().toISOString());
  persistCurrentPersonalDataAccount();
}

function loadCachedSearchEngines() {
  try {
    return normalizeSearchEngines(JSON.parse(localStorage.getItem(STORAGE_KEYS.searchEngines) || "null"));
  } catch {
    return null;
  }
}

function loadCachedPublicSites() {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEYS.publicSites) || "null");
    return normalizeCachedPublicSites(value, normalizeRemotePublicSite);
  } catch {
    return null;
  }
}

function persistCachedPublicSites() {
  localStorage.setItem(STORAGE_KEYS.publicSites, JSON.stringify({
    sites: publicSites,
    updatedAt: new Date().toISOString(),
  }));
}

function loadCachedUserSites(userId) {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEYS.userSites) || "null");
    if (!value || value.userId !== userId || !Array.isArray(value.sites)) {
      return null;
    }

    return value.sites.map(normalizeRemoteUserSite).filter(Boolean);
  } catch {
    return null;
  }
}

function persistCachedUserSites() {
  if (!state.sync.userId) {
    return;
  }

  localStorage.setItem(STORAGE_KEYS.userSites, JSON.stringify({
    userId: state.sync.userId,
    sites: state.userSites,
    updatedAt: new Date().toISOString(),
  }));
}

async function requestSupabaseAuth(path, body) {
  return requestSupabaseAuthApi(SUPABASE_CONFIG, path, body);
}

async function requestSupabaseRest(path, options = {}) {
  return requestSupabaseRestWithSession(SUPABASE_CONFIG, path, options, {
    ensureActive: ensureActiveSyncSession,
    getAccessToken: () => state.sync.accessToken,
    canRefresh: () => Boolean(state.sync.signedIn && state.sync.refreshToken),
    refresh: refreshSyncSession,
  });
}

function trackPageView() {
  if (!state.sync.enabled) {
    return;
  }

  const pagePath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (pagePath === lastTrackedPagePath) {
    return;
  }

  lastTrackedPagePath = pagePath;
  const visitorId = getAnalyticsVisitorId(localStorage, STORAGE_KEYS.analyticsVisitorId);
  const event = buildPageViewEvent(window.location, document, visitorId);

  requestSupabaseRestApi(SUPABASE_CONFIG, "/rest/v1/site_visit_events", {
    method: "POST",
    auth: false,
    headers: {
      Prefer: "return=minimal",
    },
    body: JSON.stringify(event),
  }).catch(() => {
    lastTrackedPagePath = "";
  });
}

function setSyncBusy(busy, message = "", options = {}) {
  state.sync.busy = busy;
  if (message) {
    state.sync.message = message;
  }

  if (options.rerender === false) {
    syncStatusText();
    return;
  }

  render({ preserveScroll: Boolean(options.preserveScroll) });
}

function setSyncMessage(message) {
  state.sync.message = message;
  syncStatusText();
}

function syncStatusText() {
  root.querySelectorAll('[data-role="sync-status"]').forEach((node) => { node.textContent = state.sync.message; });
}

function getErrorMessage(error) {
  const message = error instanceof Error && error.message ? error.message : "";
  return translateErrorMessage(message);
}

function translateErrorMessage(message) {
  if (!message) {
    return "未知错误";
  }

  if (/email address .* is invalid|invalid email|email.*invalid/i.test(message)) {
    return "邮箱地址格式无效，请检查是否拼写正确。";
  }

  if (/invalid login credentials|invalid credentials/i.test(message)) {
    return "邮箱或密码不正确。";
  }

  if (/email not confirmed|not confirmed|confirm/i.test(message)) {
    return "邮箱还没有完成确认，请先到邮箱点击确认链接。";
  }

  if (/already registered|user already registered|email.*already exists/i.test(message)) {
    return "这个邮箱已经注册过，请直接登录。";
  }

  if (/duplicate key|unique constraint/i.test(message)) {
    return "网站已存在或编号冲突，请刷新后重试。";
  }

  if (/password.*weak|weak password|password.*short/i.test(message)) {
    return "密码强度不够，请换一个更长或更复杂的密码。";
  }

  if (/rate limit|too many requests/i.test(message)) {
    return "请求太频繁，请稍后再试。";
  }

  return message;
}

function getAuthPendingMessage(mode, session) {
  if (mode !== "sign-up") {
    return "登录没有返回有效会话，请检查邮箱是否已确认，或确认密码是否正确。";
  }

  if (isExistingSignupResponse(session)) {
    return "这个邮箱已经注册过。请直接登录，或换一个邮箱注册。";
  }

  return "注册已提交。请到邮箱完成确认，然后回到这里登录。";
}

function getAuthErrorMessage(mode, error) {
  const message = getErrorMessage(error);
  if (mode === "sign-up" && /already|registered|exists|用户已存在|已注册/i.test(message)) {
    return "这个邮箱已经注册过。请直接登录，或换一个邮箱注册。";
  }

  return message;
}

function isExistingSignupResponse(session) {
  const user = session?.user;
  if (!user || !Array.isArray(user.identities)) {
    return false;
  }

  return user.identities.length === 0;
}

function isEmailNotConfirmedError(error) {
  return /confirm|confirmed|confirmation|邮箱确认|邮件确认|未确认/i.test(getErrorMessage(error));
}

function isInvalidLoginError(error) {
  return /invalid|credentials|login|password|密码|凭据/i.test(getErrorMessage(error));
}

function focusWorkbenchTodoInput() {
  requestAnimationFrame(() => {
    refs.workbenchTodoInput?.focus();
  });
}

function startWorkbenchClock() {
  const tick = () => {
    state.now = Date.now();
    syncWorkbenchClock();
    const delay = 60_000 - (state.now % 60_000) + 50;
    window.setTimeout(tick, delay);
  };

  tick();
}

function syncWorkbenchClock() {
  const timeNode = refs.content?.querySelector('[data-role="workbench-time"]');
  const dateNode = refs.content?.querySelector('[data-role="workbench-date"]');
  if (!timeNode || !dateNode) {
    return;
  }

  const now = new Date(state.now);
  timeNode.textContent = WORKBENCH_TIME_FORMATTER.format(now);
  dateNode.textContent = WORKBENCH_DATE_FORMATTER.format(now);
}

function syncTheme(theme) {
  state.theme = getThemeId(theme);
  document.documentElement.dataset.theme = state.theme;
  document.documentElement.style.colorScheme = state.theme;
  localStorage.setItem(STORAGE_KEYS.theme, state.theme);
  localStorage.setItem(STORAGE_KEYS.themeVersion, CURRENT_THEME_VERSION);
  applyThemePreset();
}

function syncThemePreset(themePreset) {
  state.themePreset = getThemePresetId(themePreset);
  state.themeShowcaseIndex = getThemePresetIndex(state.themePreset);
  localStorage.setItem(STORAGE_KEYS.themePreset, state.themePreset);
  applyThemePreset();
}

function syncThemeShelfExpanded(expanded) {
  state.themeShelfExpanded = Boolean(expanded);
}

function syncThemeShowcase(themeId) {
  const shelfThemes = getThemeShelfThemes();
  const index = shelfThemes.findIndex((theme) => theme.id === themeId);
  state.themeShowcaseIndex = index >= 0 ? index : 0;
}

function shiftThemeShowcase(offset) {
  const shelfThemes = getThemeShelfThemes();

  if (shelfThemes.length === 0) {
    state.themeShowcaseIndex = 0;
    return;
  }

  state.themeShowcaseIndex = (state.themeShowcaseIndex + offset + shelfThemes.length) % shelfThemes.length;
}

function applyThemePreset() {
  const preset = getThemePreset();
  const vars = preset?.vars?.[state.theme] || preset?.vars?.dark || {};
  document.documentElement.dataset.themePreset = preset.id;

  for (const [name, value] of Object.entries(vars)) {
    document.documentElement.style.setProperty(name, value);
  }
}

function handlePopState() {
  const previousSection = state.section;
  const previousPostId = state.selectedPostId;
  const previousBlogPage = state.blogPage;
  hydrateFromLocation();
  if (state.section !== previousSection) state.categoryModal.title = "";
  render();

  const changedToPost = state.section === "blog-detail" && (previousSection !== "blog-detail" || previousPostId !== state.selectedPostId);
  const changedBlogListPosition = state.section === "blog-list" && (previousSection !== "blog-list" || previousBlogPage !== state.blogPage);

  if (changedToPost || changedBlogListPosition) {
    state.pendingScrollTop = true;
  }
}

function hydrateFromLocation() {
  const url = new URL(window.location.href);
  const allBlogTags = new Set(posts.flatMap((post) => post.tags));
  const route = parseLocationRoute(url);

  state.blogQuery = route.blogSearch || "";
  state.blogTag = allBlogTags.has(route.blogTag || "") ? route.blogTag : "all";
  state.blogPage = clampPage(Number(route.page || 1), getTotalBlogPages(getFilteredPosts()));

  if (route.type === "post" && route.postId && postMap.has(route.postId)) {
    state.selectedPostId = route.postId;
    state.blogPage = getBlogPageForPost(route.postId, getPostPageSource(route.postId));
    state.section = "blog-detail";
    return;
  }

  const nextSection = getSectionId(route.type);
  if (nextSection === "user" && !state.passwordRecoveryPending && !state.sync.signedIn && !hasStoredSyncSession()) {
    state.section = "login";
    return;
  }

  state.section = nextSection === "login" && state.sync.signedIn ? "user" : nextSection;
}

function hasPasswordRecoveryHash(hash) {
  const params = new URLSearchParams(String(hash || "").replace(/^#/, ""));
  return params.get("type") === "recovery" && Boolean(params.get("access_token"));
}

function syncRoute(mode = "replace") {
  const nextPath = buildRoutePath();
  const currentPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (nextPath !== currentPath) {
    const nextUrl = new URL(nextPath, window.location.href).toString();

    if (mode === "push") {
      try {
        window.history.pushState(null, "", nextUrl);
      } catch {
        window.location.assign(nextUrl);
        return;
      }

      if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== nextPath) {
        window.location.assign(nextUrl);
      }
      return;
    }

    try {
      window.history.replaceState(null, "", nextUrl);
    } catch {
      window.location.replace(nextUrl);
      return;
    }

    if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== nextPath) {
      window.location.replace(nextUrl);
    }
  }
}

function buildRoutePath() {
  if (state.section === "user") {
    return buildQueryRoute("user");
  }

  if (state.section === "login") {
    return buildQueryRoute("login");
  }

  if (state.section === "blog-detail") {
    const post = getSelectedPost();
    if (post) {
      return buildQueryRoute("post", {
        postId: post.id,
      });
    }
    return `${window.location.pathname || "/"}`;
  }

  if (state.section === "blog-list") {
    return buildQueryRoute("blog-list", {
      blogSearch: state.blogQuery.trim(),
      blogTag: state.blogTag !== "all" ? state.blogTag : "",
      page: state.blogPage > 1 ? String(state.blogPage) : "",
    });
  }

  return `${window.location.pathname || "/"}`;
}

function buildQueryRoute(type, { postId = "", blogSearch = "", blogTag = "", page = "" } = {}) {
  const pathname = window.location.pathname || "/";
  const params = new URLSearchParams();

  if (type === "post" && postId) {
    params.set("post", postId);
  }

  if (type === "blog-list") {
    params.set("section", "blog");
  }

  if (type === "user") {
    params.set("section", "user");
  }

  if (type === "login") {
    params.set("section", "login");
  }

  if (blogSearch) {
    params.set("blogSearch", blogSearch);
  }

  if (blogTag) {
    params.set("blogTag", blogTag);
  }

  if (page) {
    params.set("page", page);
  }

  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

function buildHashRoute(type, { postId = "", blogSearch = "", blogTag = "", page = "" } = {}) {
  const params = new URLSearchParams();

  if (blogSearch) {
    params.set("blogSearch", blogSearch);
  }

  if (blogTag) {
    params.set("blogTag", blogTag);
  }

  if (page) {
    params.set("page", page);
  }

  const pathname = window.location.pathname || "/";
  const query = params.toString();

  if (type === "post" && postId) {
    return query ? `${pathname}#/post/${encodeURIComponent(postId)}?${query}` : `${pathname}#/post/${encodeURIComponent(postId)}`;
  }

  if (type === "blog-list") {
    return query ? `${pathname}#/blog?${query}` : `${pathname}#/blog`;
  }

  return pathname;
}

function getSectionHref(section) {
  if (section === "blog-list") {
    return getBlogListHref();
  }

  if (section === "user") {
    return getUserHref();
  }

  return getHomeHref();
}

function getHomeHref() {
  return `${window.location.pathname || "/"}`;
}

function getBlogListHref() {
  return buildQueryRoute("blog-list", {
    blogSearch: state.blogQuery.trim(),
    blogTag: state.blogTag !== "all" ? state.blogTag : "",
    page: state.blogPage > 1 ? String(state.blogPage) : "",
  });
}

function getUserHref() {
  return buildQueryRoute(state.sync.signedIn || hasStoredSyncSession() ? "user" : "login");
}

function getPostHref(postId) {
  return buildQueryRoute("post", { postId });
}

function parseLocationRoute(url) {
  const postId = url.searchParams.get("post") || "";
  const blogSearch = url.searchParams.get("blogSearch") || "";
  const blogTag = url.searchParams.get("blogTag") || "";
  const page = url.searchParams.get("page") || "";
  const section = url.searchParams.get("section") || "";
  const hasBlogQuery = blogSearch || blogTag || page;
  const normalizedPath = url.pathname.replace(/\/+$/, "") || "/";

  if (normalizedPath === "/login" || section === "login") {
    return {
      type: "login",
      postId: "",
      blogSearch,
      blogTag,
      page,
    };
  }

  if (normalizedPath === "/user" || normalizedPath === "/promo") {
    return {
      type: "user",
      postId: "",
      blogSearch,
      blogTag,
      page,
    };
  }

  if (section === "user" || section === "promo") {
    return {
      type: "user",
      postId: "",
      blogSearch,
      blogTag,
      page,
    };
  }

  if (postId) {
    return {
      type: "post",
      postId,
      blogSearch,
      blogTag,
      page,
    };
  }

  if (section === "blog" || hasBlogQuery) {
    return {
      type: "blog-list",
      postId: "",
      blogSearch,
      blogTag,
      page,
    };
  }

  return parseHashRoute(url.hash);
}

function parseHashRoute(hash) {
  const rawHash = String(hash || "").replace(/^#/, "");
  const [routePath, rawQuery = ""] = rawHash.split("?");
  const normalizedPath = routePath.startsWith("/") ? routePath : `/${routePath}`;
  const params = new URLSearchParams(rawQuery);

  if (normalizedPath.startsWith("/post/")) {
    return {
      type: "post",
      postId: decodeURIComponent(normalizedPath.slice("/post/".length)),
      blogSearch: params.get("blogSearch") || "",
      blogTag: params.get("blogTag") || "",
      page: params.get("page") || "",
    };
  }

  if (normalizedPath === "/blog") {
    return {
      type: "blog-list",
      postId: "",
      blogSearch: params.get("blogSearch") || "",
      blogTag: params.get("blogTag") || "",
      page: params.get("page") || "",
    };
  }

  if (normalizedPath === "/user" || normalizedPath === "/promo") {
    return {
      type: "user",
      postId: "",
      blogSearch: params.get("blogSearch") || "",
      blogTag: params.get("blogTag") || "",
      page: params.get("page") || "",
    };
  }

  if (normalizedPath === "/login") {
    return {
      type: "login",
      postId: "",
      blogSearch: params.get("blogSearch") || "",
      blogTag: params.get("blogTag") || "",
      page: params.get("page") || "",
    };
  }

  return {
    type: "nav",
    postId: "",
    blogSearch: "",
    blogTag: "",
    page: "",
  };
}

function updateSeo() {
  const title = buildPageTitle();
  const description = buildPageDescription();
  const canonicalUrl = getCanonicalUrl();
  const currentPost = state.section === "blog-detail" ? getSelectedPost() : null;

  document.title = title;
  setMetaTag("name", "description", description);
  setMetaTag("property", "og:title", title);
  setMetaTag("property", "og:description", description);
  setMetaTag("property", "og:url", canonicalUrl);
  setMetaTag("property", "og:type", currentPost ? "article" : "website");
  setMetaTag("property", "og:site_name", siteMeta.name);
  setMetaTag("name", "twitter:title", title);
  setMetaTag("name", "twitter:description", description);
  setMetaTag("name", "twitter:card", "summary");
  setMetaTag("name", "robots", "index,follow");
  setMetaTag("property", "article:published_time", currentPost ? new Date(currentPost.publishedAt).toISOString() : null);
  setLinkTag("canonical", canonicalUrl);
  setAlternateFeed();
}

function buildPageTitle() {
  if (state.section === "blog-detail") {
    const post = getSelectedPost();
    return post ? `${post.title} | ${siteMeta.name}` : `博客详情 | ${siteMeta.name}`;
  }

  if (state.section === "blog-list") {
    if (state.blogQuery) {
      return `博客搜索：${state.blogQuery} | ${siteMeta.name}`;
    }
    if (state.blogTag !== "all") {
      return `${state.blogTag} 相关文章 | ${siteMeta.name}`;
    }
    return `博客 | ${siteMeta.name}`;
  }

  if (state.section === "user") {
    return `用户中心 | ${siteMeta.name}`;
  }

  if (state.section === "login") {
    return `用户登录 | ${siteMeta.name}`;
  }

  if (state.query || state.category !== "all" || state.tag !== "all" || state.view !== "all") {
    return `导航筛选 | ${siteMeta.name}`;
  }

  return siteMeta.name;
}

function buildPageDescription() {
  if (state.section === "blog-detail") {
    const post = getSelectedPost();
    return post ? post.summary : siteMeta.description;
  }

  if (state.section === "blog-list") {
    const filteredPosts = getFilteredPosts();
    if (state.blogQuery || state.blogTag !== "all") {
      return `博客当前命中 ${filteredPosts.length} 篇文章。`;
    }
    return `当前共有 ${posts.length} 篇文章。`;
  }

  if (state.section === "user") {
    return "用户中心用于管理账号内的个人站点。";
  }

  if (state.section === "login") {
    return "登录少昊导航账号，恢复个人站点与同步数据。";
  }

  return siteMeta.description;
}

function getCanonicalBaseUrl() {
  const isLocal = /^(https?:\/\/(127\.0\.0\.1|localhost))/i.test(window.location.origin);
  return isLocal ? window.location.origin : siteMeta.url.replace(/\/+$/, "");
}

function getCanonicalUrl() {
  return new URL(buildRoutePath(), `${getCanonicalBaseUrl()}/`).href;
}

function setMetaTag(attributeName, attributeValue, content) {
  let element = document.head.querySelector(`meta[${attributeName}="${attributeValue}"]`);
  if (!content) {
    element?.remove();
    return;
  }

  if (!element) {
    element = document.createElement("meta");
    element.setAttribute(attributeName, attributeValue);
    document.head.append(element);
  }

  element.setAttribute("content", content);
}

function setLinkTag(rel, href) {
  let element = document.head.querySelector(`link[rel="${rel}"]`);
  if (!element) {
    element = document.createElement("link");
    element.setAttribute("rel", rel);
    document.head.append(element);
  }

  element.setAttribute("href", href);
}

function setAlternateFeed() {
  let element = document.head.querySelector('link[rel="alternate"][type="application/rss+xml"]');
  if (!element) {
    element = document.createElement("link");
    element.setAttribute("rel", "alternate");
    element.setAttribute("type", "application/rss+xml");
    element.setAttribute("title", `${siteMeta.name} RSS`);
    document.head.append(element);
  }

  element.setAttribute("href", new URL(siteMeta.rssPath, `${getCanonicalBaseUrl()}/`).href);
}

function loadStoredText(key) {
  return String(localStorage.getItem(key) || "");
}

function scrollPageTop() {
  const apply = () => {
    window.scrollTo(0, 0);
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    document.scrollingElement && (document.scrollingElement.scrollTop = 0);
    root.scrollTop = 0;
    refs.content && (refs.content.scrollTop = 0);
    root.querySelector(".app-shell") && (root.querySelector(".app-shell").scrollTop = 0);
    releaseActiveElement();
  };

  apply();
  window.requestAnimationFrame(apply);
  window.setTimeout(apply, 0);
}

function scrollToCurrentSectionTop() {
  const getTarget = () => {
    if (state.section === "blog-detail") {
      return refs.content?.querySelector(".article");
    }

    if (state.section === "blog-list") {
      return refs.content?.querySelector(".blog-list, .empty-state");
    }

    return refs.content?.firstElementChild || null;
  };

  const apply = () => {
    const target = getTarget();
    if (target instanceof HTMLElement) {
      target.scrollIntoView({ block: "start" });
    }
    scrollPageTop();
  };

  apply();
  window.requestAnimationFrame(apply);
  window.setTimeout(apply, 0);
  window.setTimeout(apply, 80);
}

function releaseActiveElement() {
  const activeElement = document.activeElement;
  if (activeElement && typeof activeElement.blur === "function") {
    activeElement.blur();
  }
}

function loadTodoList(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "[]");
    if (!Array.isArray(value)) {
      return [];
    }

    return value
      .map((item) => ({
        id: String(item.id || `todo-${Date.now()}`),
        text: String(item.text || "").trim(),
        done: Boolean(item.done),
      }))
      .filter((item) => item.text);
  } catch {
    return [];
  }
}

function loadIdSet(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "[]");
    if (!Array.isArray(value)) {
      return new Set();
    }

    return new Set(value.map((id) => String(id)).filter(Boolean));
  } catch {
    return new Set();
  }
}

function loadIdList(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "[]");
    if (!Array.isArray(value)) {
      return [];
    }

    return [...new Set(value.map((id) => String(id)).filter(Boolean))];
  } catch {
    return [];
  }
}

function formatDate(dateString) {
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) {
    return dateString;
  }

  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(date);
}

function formatShortDate(dateString) {
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) {
    return "--";
  }

  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function handleIconError(image) {
  if (!image) {
    return;
  }

  const fallbackSrc = image.dataset?.iconFallback || "";
  if (fallbackSrc && image.dataset.iconFallbackUsed !== "true") {
    image.dataset.iconFallbackUsed = "true";
    image.src = fallbackSrc;
    return;
  }

  const fallback = image?.nextElementSibling;
  if (fallback) {
    fallback.hidden = false;
  }
  image.hidden = true;
}

function getSiteFaviconUrl(url) {
  try {
    return new URL("/favicon.ico", url).href;
  } catch {
    return "";
  }
}

function resolveAsset(path) {
  const value = String(path || "").trim();
  if (!value) {
    return "";
  }

  try {
    const url = new URL(value, window.location.href);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

function getInitials(name) {
  const cleaned = name.replace(/[^A-Za-z0-9\u4E00-\u9FFF]/g, "");

  if (!cleaned) {
    return "?";
  }

  return cleaned.slice(0, 2).toUpperCase();
}

function getHue(value) {
  let hash = 0;

  for (const char of value) {
    hash = (hash << 5) - hash + char.charCodeAt(0);
    hash |= 0;
  }

  return Math.abs(hash) % 360;
}

function escapeHTML(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}








