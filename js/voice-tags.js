/**
 * Insert-tag catalog. Same shape as voice styles: a full list plus favorites.
 * A missing key is the built-in tags, all starred. An old comma list seeds
 * that catalog until the user edits. Choosing one inserts [tag] at the caret.
 */
(function (root, factory) {
  "use strict";
  const Styles = root.AacVoiceStyles
    || (typeof require !== "undefined" ? require("./voice-styles.js") : null);
  const List = root.AacVoiceCatalogList
    || (typeof require !== "undefined" ? require("./voice-catalog-list.js") : null);
  const api = factory(Styles, List);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.AacVoiceTags = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Styles, List) {
  "use strict";

  const STORAGE_KEY = "aac_voice_tags";
  const LEGACY_KEY = "aac_saved_tags";
  const DEFAULT_TAGS = Object.freeze([
    "laugh",
    "cry",
    "burp",
    "loud",
    "soft",
    "sing",
    "english accent",
    "irish accent",
    "pirate accent"
  ]);

  const catalogApi = Styles.createCatalog({
    builtins: DEFAULT_TAGS,
    defaultFavorites: DEFAULT_TAGS,
    rejectKey: "none",
    nameMax: Styles.STYLE_NAME_MAX
  });

  function parseLegacyList(raw) {
    return String(raw || "")
      .split(",")
      .map((part) => catalogApi.normalizeName(part))
      .filter(Boolean);
  }

  /** JSON catalog wins. A legacy comma list is read only when JSON is missing. */
  function readStored(get) {
    const stored = get(STORAGE_KEY, null);
    if (stored != null && stored !== "") {
      try {
        const raw = JSON.parse(stored);
        if (raw != null) return catalogApi.parseCatalog(raw);
      } catch (_) {}
    }
    const legacy = get(LEGACY_KEY, null);
    if (legacy != null && String(legacy).trim() !== "") {
      const names = parseLegacyList(legacy);
      if (names.length) return catalogApi.parseCatalog({ styles: names, favorites: names });
    }
    return catalogApi.defaultCatalog();
  }

  /**
   * Replace saved names. Names that stay keep their star. New names start starred.
   */
  function replaceNames(catalog, rawNames) {
    const current = catalog && Array.isArray(catalog.styles) ? catalog : catalogApi.defaultCatalog();
    const favKeys = new Set((current.favorites || []).map(catalogApi.keyOf));
    const known = new Set((current.styles || []).map(catalogApi.keyOf));
    const styles = [];
    const seen = new Set();
    (Array.isArray(rawNames) ? rawNames : []).forEach((item) => {
      const name = catalogApi.normalizeName(item);
      const key = catalogApi.keyOf(name);
      if (!key || seen.has(key)) return;
      seen.add(key);
      styles.push(name);
    });
    const favorites = styles.filter((name) => {
      const key = catalogApi.keyOf(name);
      if (!known.has(key)) return true;
      return favKeys.has(key);
    });
    return { styles, favorites };
  }

  /**
   * @param {{
   *   lsGet: (k: string, fb?: any) => any,
   *   lsSet: (k: string, v: any) => void,
   *   insertBracketTag: (name: string) => void,
   *   showBoard: () => void,
   *   setOpen: (open: boolean) => boolean,
   *   isOpen: () => boolean
   * }} deps
   */
  function create(deps) {
    const d = deps || {};
    let catalog = null;

    function ensure() {
      if (!catalog) catalog = readStored((key, fallback) => d.lsGet(key, fallback));
      return catalog;
    }

    function save(next) {
      catalog = next;
      d.lsSet(STORAGE_KEY, catalogApi.serialize(next));
    }

    function choose(name) {
      const clean = catalogApi.normalizeName(name);
      if (!clean) return;
      if (typeof d.showBoard === "function") d.showBoard();
      if (typeof d.insertBracketTag === "function") d.insertBracketTag(clean);
    }

    const list = List.create({
      api: catalogApi,
      dataset: "tag",
      noun: "tag",
      ids: {
        favorites: "voice-insert-tag-list",
        empty: "voice-tag-empty",
        editor: "voice-tags-editor-list",
        status: "voice-tags-status",
        editBtn: "voice-tag-edit-btn",
        addInput: "voice-tag-add-input",
        addBtn: "voice-tag-add-btn",
        closeBtn: "voice-tags-close-btn"
      },
      getCatalog: ensure,
      save,
      nameTitle: (name) => "Insert [" + name + "]",
      favoriteTitle: (name) => "Insert [" + name + "]",
      onFavorite: choose,
      onEditName: choose,
      isOpen: () => typeof d.isOpen === "function" && d.isOpen(),
      setOpen: (open) => typeof d.setOpen === "function" && d.setOpen(open)
    });

    function names() {
      return ensure().styles.slice();
    }

    function replaceFromNames(rawNames) {
      save(replaceNames(ensure(), rawNames));
      list.paint();
      if (typeof d.isOpen === "function" && d.isOpen()) list.paintEditor();
    }

    return {
      bind: () => list.bind(),
      names,
      replaceFromNames,
      close: () => list.close(),
      paintList: () => list.paint()
    };
  }

  return {
    STORAGE_KEY,
    LEGACY_KEY,
    DEFAULT_TAGS,
    defaultCatalog: catalogApi.defaultCatalog,
    parseCatalog: catalogApi.parseCatalog,
    normalizeName: catalogApi.normalizeName,
    add: catalogApi.add,
    toggleFavorite: catalogApi.toggleFavorite,
    trash: catalogApi.trash,
    isFavorite: catalogApi.isFavorite,
    serialize: catalogApi.serialize,
    readStored,
    replaceNames,
    create
  };
});
