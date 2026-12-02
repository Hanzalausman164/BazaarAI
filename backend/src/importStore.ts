/**
 * Import (or re-sync) a REAL store from Shopify or WooCommerce.
 *
 *   npm run import:store -- --url <store-url> --store-id <id> --name "<Store name>" --vertical <vertical> [--platform auto|shopify|woocommerce] [--dry-run]
 *   npm run import:store -- --file <products.json|export.csv> --store-id <id> --name "<Store name>" --vertical <vertical>
 *   (npm run import:shopify / import:woocommerce are the same with the platform fixed)
 *
 * - creates the store with data_origin = "real" if it doesn't exist (refuses to import into a synthetic store)
 * - adds placeholder policies flagged needs_review: the assistant hands off instead of quoting them until the
 *   merchant confirms each one in the dashboard (Policies tab)
 * - prints the diff (added / updated / unchanged / missing / skipped)
 * The store URL is taken from the command line only; nothing about the real store is written to the repository.
 */
import fs from "node:fs";
import { openDb } from "./db.ts";
import { upsertStore, addPlaceholderPolicies, loadAllSynthetic } from "./catalog.ts";
import { ImportError, type ImportSource, type MappedProduct } from "./importHttp.ts";
import { syncImported } from "./importSync.ts";
import { fetchStoreProducts, parseImportFile, PLATFORM_LABEL, type PlatformChoice } from "./importers.ts";
import { money } from "./i18n.ts";

const args = process.argv.slice(2);
const arg = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const flag = (n: string) => args.includes(`--${n}`);

function usage(msg?: string): never {
  if (msg) console.error(`Error: ${msg}\n`);
  console.error('Usage: npm run import:store -- --url <store-url> --store-id <id> --name "<Store name>" --vertical <vertical> [--platform auto|shopify|woocommerce] [--dry-run]');
  console.error('   or: npm run import:store -- --file <products.json|export.csv> --store-id <id> --name "<Store name>" --vertical <vertical>');
  process.exit(2);
}

async function main() {
  const url = arg("url"), file = arg("file"), storeId = arg("store-id"), name = arg("name"), vertical = arg("vertical") ?? "general";
  const dryRun = flag("dry-run");
  const platformArg = (arg("platform") ?? "auto") as PlatformChoice;
  if (!["auto", "shopify", "woocommerce"].includes(platformArg)) usage("--platform must be auto, shopify or woocommerce");
  if (!url && !file) usage("give --url or --file");
  if (!storeId || !/^[a-z0-9][a-z0-9-]{1,39}$/.test(storeId)) usage("--store-id must be 2-40 chars: lowercase letters, digits, dashes");

  const db = openDb();
  // first run on an empty database: seed the synthetic demo stores too (the server only seeds an empty DB)
  if (!(db.prepare("SELECT COUNT(*) c FROM stores").get() as any).c) {
    loadAllSynthetic(db);
    console.log("Empty database: seeded the synthetic demo stores first.");
  }

  const existing = db.prepare("SELECT id, name, data_origin FROM stores WHERE id=?").get(storeId) as { id: string; name: string; data_origin: string } | undefined;
  if (existing && existing.data_origin !== "real") usage(`store "${storeId}" exists and is ${existing.data_origin}; use a different --store-id for the real store`);
  if (!existing && !name) usage("--name is required when creating a new store");

  let items: MappedProduct[]; let sourceUrl: string | null = null; let platform: ImportSource;
  if (file) {
    const r = parseImportFile(fs.readFileSync(file, "utf8"), platformArg);
    items = r.items; platform = r.platform;
    console.log(`Read ${items.length} products from ${file} (${PLATFORM_LABEL[platform]} export)`);
  } else {
    console.log(`Fetching products from ${url} (${platformArg === "auto" ? "detecting Shopify / WooCommerce" : PLATFORM_LABEL[platformArg]}) ...`);
    const r = await fetchStoreProducts(url!, platformArg);
    sourceUrl = r.base; items = r.items; platform = r.platform;
    console.log(`Fetched ${items.length} products from ${r.base} (${PLATFORM_LABEL[platform]})`);
  }

  if (!existing && !dryRun) {
    upsertStore(db, { id: storeId, name: name!, vertical, data_origin: "real" });
    console.log(`Created store "${storeId}" (${name}, ${vertical}) with data_origin = real`);
  }
  if (!existing && dryRun) {
    // the dry run still needs a store row to diff against; nothing is written for a store that doesn't exist yet
    console.log(`(dry run) store "${storeId}" would be created with data_origin = real`);
  }

  const diff = existing || !dryRun
    ? syncImported(db, storeId, items, { source: platform, dryRun, sourceUrl })
    : { dryRun: true, added: items.filter((i) => !i.skip).map((i) => ({ name: i.name, price: i.price!, in_stock: i.in_stock, category: i.category })), updated: [], unchanged: 0, missing_from_source: [], skipped: items.filter((i) => i.skip).map((i) => ({ name: i.name, reason: i.skip! })) };

  if (!dryRun) {
    const added = addPlaceholderPolicies(db, storeId);
    if (added.length) console.log(`Added placeholder policies (need the owner's confirmation in the dashboard before the assistant uses them): ${added.join(", ")}`);
  }

  console.log(`\n${dryRun ? "DRY RUN (nothing written)" : "SYNC APPLIED"}`);
  console.log(`  added: ${diff.added.length}   updated: ${diff.updated.length}   unchanged: ${diff.unchanged}   missing from source: ${diff.missing_from_source.length}   skipped: ${diff.skipped.length}`);
  for (const a of diff.added) console.log(`  + ${a.name}  ${money(a.price)}  ${a.in_stock ? "in stock" : "out of stock"}  [${a.category}]`);
  for (const u of diff.updated) console.log(`  ~ ${u.name}  ${u.fields.join(", ")}${u.fields.includes("price") ? `  ${money(u.old_price)} -> ${money(u.new_price)}` : ""}${u.fields.includes("stock") ? `  ${u.old_in_stock ? "in" : "out"} -> ${u.new_in_stock ? "in" : "out"}` : ""}`);
  for (const mi of diff.missing_from_source) console.log(`  - ${mi.name}  (no longer in the source${mi.was_in_stock ? "; marked out of stock" : ""})`);
  for (const s of diff.skipped) console.log(`  ! skipped ${s.name}: ${s.reason}`);
  if (!dryRun) console.log(`\nNext: open the dashboard for "${storeId}", confirm the policies, and generate Urdu / Roman Urdu aliases (Products tab).`);
}

main().catch((e) => {
  console.error(e instanceof ImportError ? `Error: ${e.message}` : e);
  process.exit(1);
});
