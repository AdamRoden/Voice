/**
 * Favorites list and editor for one voice catalog (styles or tags).
 * The caller stores the catalog and decides what a name click does.
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.AacVoiceCatalogList = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function $(id) {
    return document.getElementById(id);
  }

  /**
   * @param {{
   *   api: { keyOf: Function, isFavorite: Function, add: Function, toggleFavorite: Function, trash: Function },
   *   dataset: string,
   *   noun: string,
   *   ids: { favorites: string, empty: string, editor: string, status: string, editBtn: string, addInput: string, addBtn: string, closeBtn: string },
   *   getCatalog: () => { styles: string[], favorites: string[] },
   *   save: (catalog: object) => void,
   *   currentKey?: () => string,
   *   nameTitle: (name: string, selected: boolean) => string,
   *   favoriteTitle?: (name: string) => string,
   *   onFavorite: (name: string) => void,
   *   onEditName: (name: string) => void,
   *   isOpen: () => boolean,
   *   setOpen: (open: boolean) => boolean
   * }} spec
   */
  function create(spec) {
    const api = spec.api;
    const ids = spec.ids;
    const attr = "data-" + spec.dataset;
    const noun = spec.noun || "name";

    function activeKey() {
      if (typeof spec.currentKey !== "function") return null;
      return api.keyOf(spec.currentKey()) || "";
    }

    function setStatus(text) {
      const el = $(ids.status);
      if (el) el.textContent = text || "";
    }

    function syncEditExpanded() {
      const btn = $(ids.editBtn);
      if (!btn) return;
      const open = typeof spec.isOpen === "function" && spec.isOpen();
      btn.setAttribute("aria-expanded", open ? "true" : "false");
    }

    function paintFavorite(row, catalog) {
      const label = row.getAttribute(attr) || "";
      const star = row.querySelector(".voice-fav-btn");
      if (!star) return;
      const fav = api.isFavorite(catalog, label);
      star.classList.toggle("is-on", fav);
      star.title = fav ? "Remove from favorites" : "Add to favorites";
      star.setAttribute("aria-label", (fav ? "Remove " : "Add ") + label + (fav ? " from favorites" : " to favorites"));
      star.setAttribute("aria-pressed", fav ? "true" : "false");
      const icon = star.querySelector(".material-symbols-outlined");
      if (icon) icon.textContent = fav ? "star" : "star_border";
    }

    function paintName(pick, name, selected) {
      const title = spec.nameTitle(name, !!selected);
      if (title) pick.title = title;
      if (activeKey() != null) pick.setAttribute("aria-pressed", selected ? "true" : "false");
    }

    function appendEditorRow(list, catalog, name) {
      const current = activeKey();
      const selected = current != null && api.keyOf(name) === current;
      const row = document.createElement("div");
      row.className = "voice-style-editor-row";
      if (selected) row.classList.add("is-selected");
      row.setAttribute(attr, name);

      const star = document.createElement("button");
      star.type = "button";
      star.className = "voice-fav-btn";
      const starIcon = document.createElement("span");
      starIcon.className = "material-symbols-outlined icon-small";
      star.appendChild(starIcon);

      const pick = document.createElement("button");
      pick.type = "button";
      pick.className = "voice-style-editor-name";
      pick.textContent = name;
      paintName(pick, name, selected);

      const trash = document.createElement("button");
      trash.type = "button";
      trash.className = "icon-btn voice-style-trash";
      trash.title = "Trash " + noun;
      trash.setAttribute("aria-label", "Trash " + name);
      const icon = document.createElement("span");
      icon.className = "material-symbols-outlined";
      icon.textContent = "delete";
      trash.appendChild(icon);

      row.appendChild(star);
      row.appendChild(pick);
      row.appendChild(trash);
      list.appendChild(row);
      paintFavorite(row, catalog);
      return row;
    }

    function paintEditor() {
      const list = $(ids.editor);
      if (!list) return;
      const catalog = spec.getCatalog();
      list.textContent = "";
      (catalog.styles || []).forEach((name) => appendEditorRow(list, catalog, name));
    }

    function syncEditorSelection() {
      const current = activeKey();
      if (current == null) return;
      const list = $(ids.editor);
      if (!list || typeof spec.isOpen !== "function" || !spec.isOpen()) return;
      const rows = list.children;
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const selected = api.keyOf(row.getAttribute(attr) || "") === current;
        row.classList.toggle("is-selected", selected);
        const pick = row.querySelector(".voice-style-editor-name");
        if (pick) paintName(pick, row.getAttribute(attr) || "", selected);
      }
    }

    function paint() {
      const list = $(ids.favorites);
      if (!list) return;
      const catalog = spec.getCatalog();
      const names = catalog.favorites || [];
      const current = activeKey();
      list.textContent = "";
      names.forEach((name) => {
        if (current && api.keyOf(name) === current) return;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "voice-style-option";
        btn.setAttribute("role", "option");
        btn.setAttribute(attr, name);
        btn.textContent = name;
        if (typeof spec.favoriteTitle === "function") btn.title = spec.favoriteTitle(name);
        list.appendChild(btn);
      });
      const empty = $(ids.empty);
      if (empty) empty.hidden = names.length > 0;
      syncEditorSelection();
    }

    function persist(next) {
      spec.save(next);
      paint();
    }

    function open() {
      const add = $(ids.addInput);
      if (add) add.value = "";
      setStatus("");
      paintEditor();
      if (typeof spec.setOpen === "function") spec.setOpen(true);
      syncEditExpanded();
    }

    function close() {
      if (typeof spec.isOpen === "function" && !spec.isOpen()) return false;
      if (typeof spec.setOpen !== "function") return false;
      const closed = spec.setOpen(false);
      if (closed) syncEditExpanded();
      return !!closed;
    }

    function addFromInput() {
      const input = $(ids.addInput);
      if (!input) return;
      const result = api.add(spec.getCatalog(), input.value);
      if (!result.ok) {
        setStatus(result.reason === "duplicate" ? "Already in the list." : "Type a " + noun + " name.");
        try { input.focus({ preventScroll: true }); } catch (_) { input.focus(); }
        return;
      }
      input.value = "";
      setStatus("");
      persist(result.catalog);
      const list = $(ids.editor);
      if (!list) return;
      const row = appendEditorRow(list, result.catalog, result.name);
      if (row && row.scrollIntoView) row.scrollIntoView({ block: "nearest" });
    }

    function bind() {
      paint();
      $(ids.favorites)?.addEventListener("click", (event) => {
        const btn = event.target.closest("[" + attr + "]");
        const list = $(ids.favorites);
        if (!btn || !list || !list.contains(btn)) return;
        spec.onFavorite(btn.getAttribute(attr) || "");
      });
      $(ids.editBtn)?.addEventListener("click", () => {
        if (typeof spec.isOpen === "function" && spec.isOpen()) close();
        else open();
      });
      $(ids.closeBtn)?.addEventListener("click", () => close());
      $(ids.addBtn)?.addEventListener("click", () => addFromInput());
      $(ids.addInput)?.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
        if (event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        addFromInput();
      });
      $(ids.editor)?.addEventListener("click", (event) => {
        const list = $(ids.editor);
        const row = event.target.closest("[" + attr + "]");
        if (!row || !list || !list.contains(row)) return;
        const name = row.getAttribute(attr) || "";
        if (event.target.closest(".voice-fav-btn")) {
          const next = api.toggleFavorite(spec.getCatalog(), name);
          persist(next);
          paintFavorite(row, spec.getCatalog());
          return;
        }
        if (event.target.closest(".voice-style-trash")) {
          const result = api.trash(spec.getCatalog(), name);
          if (!result.ok) return;
          persist(result.catalog);
          row.remove();
          return;
        }
        if (event.target.closest(".voice-style-editor-name")) spec.onEditName(name);
      });
    }

    return { bind, paint, paintEditor, open, close };
  }

  return { create };
});
