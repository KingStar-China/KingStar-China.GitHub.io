export function normalizeUserSiteDraft(draft) {
  const name = String(draft.name || "").trim();
  const url = normalizeHttpUrl(draft.url);
  const category = String(draft.category || "").trim();

  if (!name || !url || !category) {
    return null;
  }

  return {
    name,
    url,
    category,
    tags: parseTags(draft.tags),
    aliases: parseTags(draft.aliases),
    icon: normalizeOptionalHttpUrl(draft.icon),
    description: String(draft.description || "").trim(),
  };
}

export function preserveUnchangedSiteFields(site, draft, original) {
  if (!site || !original) return site;
  const result = { ...site };
  for (const field of ["tags", "aliases"]) {
    const values = Array.isArray(original[field]) ? original[field] : [];
    if (String(draft[field] || "") === values.join("，")) result[field] = [...values];
  }
  if (String(draft.icon || "").trim() === String(original.icon || "").trim()) result.icon = original.icon || "";
  return result;
}

export function getCategorySites(sites, category) {
  if (!category) return [];
  return (Array.isArray(sites) ? sites : []).filter((site) => (site.category || "个人") === category);
}

export function isPrivateOnlyCategory(sites, category) {
  const categorySites = getCategorySites(sites, category);
  return categorySites.length > 0 && categorySites.every((site) => site.source === "user");
}

export function getCategoryVisibilityCandidates(sites, category, target) {
  if (!["public", "private"].includes(target)) return [];
  return getCategorySites(sites, category).filter((site) => {
    const visibility = site.source === "user" ? "private" : "public";
    return visibility !== target;
  });
}

export function normalizeRemoteUserSite(site) {
  if (!site || typeof site !== "object") {
    return null;
  }

  const name = String(site.name || "").trim();
  const url = normalizeHttpUrl(site.url);
  const id = String(site.id || "").trim();

  if (!id || !name || !url) {
    return null;
  }

  return {
    id,
    name,
    url,
    category: String(site.category || "个人").trim() || "个人",
    tags: Array.isArray(site.tags) ? site.tags.map((tag) => String(tag).trim()).filter(Boolean) : [],
    aliases: Array.isArray(site.aliases) ? site.aliases.map((alias) => String(alias).trim()).filter(Boolean) : [],
    icon: normalizeRemoteIcon(site.icon),
    description: normalizeRemoteDescription(site.description),
    createdAt: normalizeRemoteTimestamp(site.created_at || site.createdAt),
    updatedAt: normalizeRemoteTimestamp(site.updated_at || site.updatedAt),
    source: "user",
  };
}

export function mergeSitesBySubmittedAt(userSites, publicSites) {
  return [
    ...withOriginalIndex(userSites),
    ...withOriginalIndex(publicSites, Array.isArray(userSites) ? userSites.length : 0),
  ]
    .sort((left, right) => {
      const leftTime = getSubmittedTime(left.site);
      const rightTime = getSubmittedTime(right.site);

      if (leftTime !== rightTime) {
        return rightTime - leftTime;
      }

      return left.index - right.index;
    })
    .map((entry) => entry.site);
}

function withOriginalIndex(sites, offset = 0) {
  return (Array.isArray(sites) ? sites : []).map((site, index) => ({
    site,
    index: offset + index,
  }));
}

function getSubmittedTime(site) {
  const submittedAt = site?.createdAt || site?.created_at;
  const timestamp = Date.parse(String(submittedAt || ""));
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function normalizeRemoteTimestamp(value) {
  const timestamp = String(value || "").trim();
  return Number.isFinite(Date.parse(timestamp)) ? timestamp : "";
}

function normalizeRemoteDescription(value) {
  const description = String(value || "").trim();
  return description === "我的自定义站点" ? "" : description;
}

function normalizeRemoteIcon(value) {
  const icon = String(value || "").trim();
  if (!icon || !/^https?:\/\//i.test(icon)) {
    return icon;
  }

  return normalizeHttpUrl(icon);
}

function normalizeHttpUrl(value) {
  try {
    const rawValue = String(value || "").trim();
    const url = new URL(hasHttpProtocol(rawValue) ? rawValue : `https://${rawValue}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return "";
    }

    return url.href;
  } catch {
    return "";
  }
}

function normalizeOptionalHttpUrl(value) {
  const rawValue = String(value || "").trim();
  if (/^\/?icon\//i.test(rawValue)) {
    return /^\/?icon\/[^\s?#\\]+$/i.test(rawValue) && !rawValue.split("/").some((part) => part === "." || part === "..") ? rawValue : "";
  }
  if (/^data:/i.test(rawValue)) {
    return /^data:image\/(?:png|jpeg|webp|svg\+xml|x-icon|vnd\.microsoft\.icon);base64,[a-z0-9+/=]+$/i.test(rawValue) ? rawValue : "";
  }
  return rawValue ? normalizeHttpUrl(rawValue) : "";
}

function hasHttpProtocol(value) {
  return /^https?:\/\//i.test(value);
}

function parseTags(value) {
  return [...new Set(String(value || "")
    .split(/[,，、\s]+/g)
    .map((tag) => tag.trim())
    .filter(Boolean))]
    .slice(0, 8);
}
