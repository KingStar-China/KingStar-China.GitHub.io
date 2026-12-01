export function normalizeOrderPins(value, scope, userId = "") {
  if (!Array.isArray(value)) return [];
  return value.filter((pin) => pin && pin.scope === scope
    && (scope === "global" ? pin.owner_id == null : pin.owner_id === userId)
    && ["site", "category"].includes(pin.item_type)
    && typeof pin.item_key === "string" && pin.item_key.trim()
    && typeof pin.pinned_at === "string" && Number.isFinite(Date.parse(pin.pinned_at)))
    .map(({ scope: pinScope, owner_id, item_type, item_key, pinned_at }) => ({ scope: pinScope, owner_id, item_type, item_key, pinned_at }));
}

export function mergeOrderPins(current, incoming) {
  const pins = new Map();
  for (const pin of [...current, ...incoming]) {
    const key = JSON.stringify([pin.scope, pin.owner_id, pin.item_type, pin.item_key]);
    const previous = pins.get(key);
    if (!previous || pinTime(pin) > pinTime(previous)) pins.set(key, pin);
  }
  return [...pins.values()];
}

export function getOrderPriorities(globalPins, personalPins) {
  const sorted = [...globalPins, ...personalPins].sort((left, right) => pinTime(right) - pinTime(left));
  return {
    sites: sorted.filter((pin) => pin.item_type === "site")
      .map((pin) => `${pin.scope === "global" ? "public" : "private"}:${pin.item_key}`),
    categories: sorted.filter((pin) => pin.item_type === "category").map((pin) => pin.item_key),
  };
}

export function getSitePriorityKey(site) {
  return `${site.source === "user" ? "private" : "public"}:${site.id}`;
}

export function sortByPriority(items, order, getKey) {
  const ranks = new Map();
  for (const key of Array.isArray(order) ? order : []) {
    if (!ranks.has(key)) ranks.set(key, ranks.size);
  }

  return items
    .map((item, index) => ({ item, index, rank: ranks.get(getKey(item)) ?? Number.MAX_SAFE_INTEGER }))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map(({ item }) => item);
}

function pinTime(pin) {
  const milliseconds = Date.parse(pin.pinned_at);
  const fraction = /\.(\d+)/.exec(pin.pinned_at)?.[1] || "";
  const microseconds = Number((fraction + "000000").slice(3, 6));
  return milliseconds * 1000 + microseconds;
}
