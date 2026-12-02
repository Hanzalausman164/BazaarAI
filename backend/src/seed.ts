import { openDb } from "./db.ts";
import { loadAllSynthetic } from "./catalog.ts";

const db = openDb();
const ids = loadAllSynthetic(db);
for (const id of ids) {
  const n = (db.prepare("SELECT COUNT(*) c FROM products WHERE store_id=?").get(id) as any).c;
  console.log(`Seeded ${id}: ${n} products (synthetic)`);
}
