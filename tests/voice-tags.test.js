"use strict";

const assert = require("assert");
const Tags = require("../js/voice-tags.js");

let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log("ok  " + name);
  } catch (err) {
    failed += 1;
    console.error("FAIL " + name);
    console.error(err && err.stack || err);
  }
}

test("a missing tag catalog is the built-in list, all starred", () => {
  assert.deepStrictEqual(Tags.DEFAULT_TAGS, [
    "laugh", "cry", "burp", "loud", "soft", "sing",
    "english accent", "irish accent", "pirate accent"
  ]);
  const catalog = Tags.parseCatalog(null);
  assert.deepStrictEqual(catalog.styles, Tags.DEFAULT_TAGS);
  assert.deepStrictEqual(catalog.favorites, Tags.DEFAULT_TAGS);
});

test("an empty styles array is a real tag catalog", () => {
  const catalog = Tags.parseCatalog({ styles: [], favorites: ["laugh"] });
  assert.deepStrictEqual(catalog.styles, []);
  assert.deepStrictEqual(catalog.favorites, []);
});

test("tag names drop brackets and reject none", () => {
  const catalog = Tags.parseCatalog({
    styles: [" [Laugh] ", "none", "", "soft  night"],
    favorites: ["laugh"]
  });
  assert.deepStrictEqual(catalog.styles, ["Laugh", "soft night"]);
  assert.deepStrictEqual(catalog.favorites, ["Laugh"]);
  assert.strictEqual(Tags.normalizeName("none"), "");
  assert.strictEqual(Tags.normalizeName("[whisper]"), "whisper");
});

test("json wins, and a missing key seeds from the comma list without writing", () => {
  const json = Tags.serialize(Tags.parseCatalog({ styles: ["soft"], favorites: [] }));
  const fromJson = Tags.readStored((key) => {
    if (key === Tags.STORAGE_KEY) return json;
    if (key === Tags.LEGACY_KEY) return "laugh, cry";
    return null;
  });
  assert.deepStrictEqual(fromJson.styles, ["soft"]);
  assert.deepStrictEqual(fromJson.favorites, []);

  const seeded = Tags.readStored((key) => {
    if (key === Tags.LEGACY_KEY) return "[laugh], none, giggle";
    return null;
  });
  assert.deepStrictEqual(seeded.styles, ["laugh", "giggle"]);
  assert.deepStrictEqual(seeded.favorites, ["laugh", "giggle"]);

  const empty = Tags.readStored((key) => (
    key === Tags.STORAGE_KEY ? "{\"styles\":[],\"favorites\":[]}" : "laugh"
  ));
  assert.deepStrictEqual(empty.styles, []);

  const fresh = Tags.readStored(() => null);
  assert.deepStrictEqual(fresh.styles, Tags.DEFAULT_TAGS);
});

test("replacing names keeps stars on survivors and stars new names", () => {
  let catalog = Tags.toggleFavorite(Tags.defaultCatalog(), "laugh");
  catalog = Tags.replaceNames(catalog, ["laugh", "cry", "none", "giggle", "Giggle"]);
  assert.deepStrictEqual(catalog.styles, ["laugh", "cry", "giggle"]);
  assert.strictEqual(Tags.isFavorite(catalog, "laugh"), false);
  assert.strictEqual(Tags.isFavorite(catalog, "cry"), true);
  assert.strictEqual(Tags.isFavorite(catalog, "giggle"), true);
});

test("add stars the new tag and trash removes it", () => {
  const start = Tags.defaultCatalog();
  const added = Tags.add(start, " [giggle] ");
  assert.strictEqual(added.ok, true);
  assert.strictEqual(added.name, "giggle");
  assert.ok(Tags.isFavorite(added.catalog, "giggle"));
  assert.strictEqual(Tags.add(added.catalog, "Giggle").ok, false);
  assert.strictEqual(Tags.add(start, "none").reason, "empty");
  let catalog = Tags.toggleFavorite(added.catalog, "giggle");
  assert.strictEqual(Tags.isFavorite(catalog, "giggle"), false);
  const trashed = Tags.trash(catalog, "laugh");
  assert.strictEqual(trashed.ok, true);
  assert.ok(trashed.catalog.styles.indexOf("laugh") < 0);
  assert.ok(trashed.catalog.favorites.indexOf("laugh") < 0);
  assert.strictEqual(JSON.parse(Tags.serialize(trashed.catalog)).styles.indexOf("laugh"), -1);
});

if (failed) {
  console.error(failed + " failed");
  process.exit(1);
}
