/**
 * Voice style catalog: built-in names, favorites, and trash.
 * The side list shows favorites. The editor shows every remaining style.
 * Missing storage means the built-in styles, with begging, strict, flirt,
 * happy, indignant, and sing loud starred. "none" is not a style name.
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.AacVoiceStyles = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const NONE_STYLE = "none";
  const STYLE_NAME_MAX = 40;
  const BUILTIN_VOICE_STYLES = Object.freeze([
    "anxious",
    "begging",
    "strict",
    "dull",
    "excited",
    "flirt",
    "happy",
    "indignant",
    "sad",
    "sing",
    "sing loud",
    "whisper",
    "yell"
  ]);
  const DEFAULT_FAVORITE_STYLES = Object.freeze([
    "begging",
    "strict",
    "flirt",
    "happy",
    "indignant",
    "sing loud"
  ]);

  function keyOf(name) {
    return String(name == null ? "" : name).trim().toLowerCase();
  }

  /**
   * A styles-shaped catalog. Missing storage is the built-in list.
   * rejectKey drops that name (styles reject "none"). New names start starred.
   */
  function createCatalog(spec) {
    const options = spec || {};
    const builtins = Object.freeze((options.builtins || []).slice());
    const defaultFavoriteKeys = new Set((options.defaultFavorites || []).map(keyOf));
    const nameMax = options.nameMax || STYLE_NAME_MAX;
    const rejectKey = options.rejectKey ? keyOf(options.rejectKey) : "";

    function normalizeName(raw) {
      let t = String(raw == null ? "" : raw).trim();
      if (t.length >= 2 && t.charAt(0) === "[" && t.charAt(t.length - 1) === "]") {
        t = t.slice(1, -1).trim();
      }
      t = t.replace(/[\[\]]/g, "").replace(/\s+/g, " ").trim();
      if (!t || (rejectKey && keyOf(t) === rejectKey)) return "";
      if (t.length > nameMax) t = t.slice(0, nameMax).trim();
      if (!t || (rejectKey && keyOf(t) === rejectKey)) return "";
      return t;
    }

    function defaultCatalog() {
      const styles = builtins.slice();
      return {
        styles,
        favorites: styles.filter((name) => defaultFavoriteKeys.has(keyOf(name)))
      };
    }

    function cloneCatalog(catalog) {
      const source = catalog || defaultCatalog();
      return {
        styles: (source.styles || []).slice(),
        favorites: (source.favorites || []).slice()
      };
    }

    /** Null, or an object without a styles array, is the untouched default. */
    function parseCatalog(raw) {
      if (!raw || typeof raw !== "object" || !Array.isArray(raw.styles)) return defaultCatalog();
      const styles = [];
      const seen = new Set();
      raw.styles.forEach((item) => {
        const name = normalizeName(item);
        const key = keyOf(name);
        if (!key || seen.has(key)) return;
        seen.add(key);
        styles.push(name);
      });
      const favKeys = new Set();
      (Array.isArray(raw.favorites) ? raw.favorites : []).forEach((item) => {
        const key = keyOf(normalizeName(item));
        if (key && seen.has(key)) favKeys.add(key);
      });
      return {
        styles,
        favorites: styles.filter((name) => favKeys.has(keyOf(name)))
      };
    }

    function serialize(catalog) {
      const next = cloneCatalog(catalog);
      return JSON.stringify({
        styles: next.styles,
        favorites: next.favorites
      });
    }

    function add(catalog, raw) {
      const name = normalizeName(raw);
      const current = cloneCatalog(catalog);
      if (!name) return { catalog: current, ok: false, reason: "empty" };
      if (current.styles.some((style) => keyOf(style) === keyOf(name))) {
        return { catalog: current, ok: false, reason: "duplicate", name };
      }
      current.styles.push(name);
      current.favorites.push(name);
      return { catalog: current, ok: true, name };
    }

    function toggleFavorite(catalog, name) {
      const current = cloneCatalog(catalog);
      const key = keyOf(name);
      const match = current.styles.find((style) => keyOf(style) === key);
      if (!match) return current;
      const favKeys = new Set(current.favorites.map(keyOf));
      if (favKeys.has(key)) favKeys.delete(key);
      else favKeys.add(key);
      current.favorites = current.styles.filter((style) => favKeys.has(keyOf(style)));
      return current;
    }

    function trash(catalog, name) {
      const current = cloneCatalog(catalog);
      const key = keyOf(normalizeName(name));
      if (!key || !current.styles.some((style) => keyOf(style) === key)) {
        return { catalog: current, ok: false, reason: "missing" };
      }
      current.styles = current.styles.filter((style) => keyOf(style) !== key);
      current.favorites = current.favorites.filter((style) => keyOf(style) !== key);
      return { catalog: current, ok: true };
    }

    function isFavorite(catalog, name) {
      const key = keyOf(name);
      if (!catalog || !key) return false;
      return (catalog.favorites || []).some((style) => keyOf(style) === key);
    }

    return {
      builtins,
      nameMax,
      keyOf,
      normalizeName,
      defaultCatalog,
      parseCatalog,
      serialize,
      add,
      toggleFavorite,
      trash,
      isFavorite
    };
  }

  const styles = createCatalog({
    builtins: BUILTIN_VOICE_STYLES,
    defaultFavorites: DEFAULT_FAVORITE_STYLES,
    rejectKey: NONE_STYLE,
    nameMax: STYLE_NAME_MAX
  });

  return {
    NONE_STYLE,
    STYLE_NAME_MAX,
    BUILTIN_VOICE_STYLES,
    keyOf,
    normalizeStyleName: styles.normalizeName,
    defaultCatalog: styles.defaultCatalog,
    parseCatalog: styles.parseCatalog,
    serialize: styles.serialize,
    addStyle: styles.add,
    toggleFavorite: styles.toggleFavorite,
    trashStyle: styles.trash,
    isFavorite: styles.isFavorite,
    createCatalog
  };
});
