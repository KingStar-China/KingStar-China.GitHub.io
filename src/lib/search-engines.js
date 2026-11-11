// Reject the entire remote list if it is malformed; a partial list could hide engines.
export function normalizeSearchEngines(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 99) return null;
  const ids = new Set();
  const priorities = new Set();
  const result = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const label = typeof item.label === "string" ? item.label.trim() : "";
    const placeholder = typeof item.placeholder === "string" ? item.placeholder.trim() : "";
    const urlTemplate = typeof item.urlTemplate === "string" ? item.urlTemplate.trim() : "";
    const priority = item.priority;
    if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(id) || ids.has(id) || !label || label.length > 60
      || !placeholder || placeholder.length > 200 || urlTemplate.length > 2000 || !urlTemplate.includes("{query}")
      || !Number.isInteger(priority) || priority < 1 || priority > 99 || priorities.has(priority)
      || (item.hidden !== undefined && typeof item.hidden !== "boolean")) return null;
    try {
      const url = new URL(urlTemplate.replace(/{query}/g, "test"));
      if (!["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password) return null;
    } catch { return null; }
    ids.add(id);
    priorities.add(priority);
    result.push({ id, label, placeholder, urlTemplate, priority, hidden: item.hidden === true });
  }
  return result.some((engine) => !engine.hidden) ? result.sort((a, b) => a.priority - b.priority) : null;
}

export function getVisibleSearchEngines(engines) {
  return engines.filter((engine) => !engine.hidden);
}

export function selectSearchEngine(engines, id) {
  const visible = getVisibleSearchEngines(engines);
  return visible.find((engine) => engine.id === id) || visible[0];
}

export function buildSearchUrl(engine, query) {
  return engine.urlTemplate.replace(/{query}/g, encodeURIComponent(query));
}
