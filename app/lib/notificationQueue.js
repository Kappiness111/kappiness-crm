export function findNewNotifications({
  items = [],
  sourceStatus = {},
  previous = {},
  read = new Set(),
  seen = new Set(),
}) {
  const previousStatus = previous.sourceStatus || {};
  const previousIds = previous.idsBySource || {};
  const sources = new Set([...Object.keys(previousStatus), ...Object.keys(sourceStatus)]);
  const snapshot = { sourceStatus: {}, idsBySource: {} };
  const fresh = new Map();

  sources.forEach((source) => {
    const loaded = sourceStatus[source] === true;
    snapshot.sourceStatus[source] = loaded;

    if (!loaded) {
      snapshot.idsBySource[source] = previousIds[source] || new Set();
      return;
    }

    const sourceItems = items.filter((item) => item.id != null && item.sources && item.sources.includes(source));
    const ids = new Set(sourceItems.map((item) => item.id));
    if (previousStatus[source] === true) {
      sourceItems.forEach((item) => {
        if (
          item.category !== "reminder" &&
          !previousIds[source]?.has(item.id) &&
          !read.has(item.id) &&
          !seen.has(item.id)
        ) {
          fresh.set(item.id, item);
        }
      });
    }
    snapshot.idsBySource[source] = ids;
  });

  return {
    fresh: [...fresh.values()].sort((a, b) => new Date(a.at) - new Date(b.at)),
    snapshot,
  };
}
