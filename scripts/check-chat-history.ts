import assert from "node:assert/strict";
import { migrationDatabase } from "../backend/db/migration-target";
import {
  appendTurn,
  listChats,
  loadChat,
  renameChat,
  deleteChat,
} from "../backend/genie/history";

async function check() {
  const { db, close } = migrationDatabase();
  const user = crypto.randomUUID(),
    other = crypto.randomUUID(),
    id = crypto.randomUUID();
  const rollback = new Error("Completed checks");
  try {
    await db.transaction(async (tx) => {
      await appendTurn(tx, user, id, "Dosa", "One dosa");
      assert.equal((await listChats(tx, user)).length, 1);
      assert.deepEqual(await loadChat(tx, other, id), []);
      assert.equal(await renameChat(tx, other, id, "changed"), false);
      assert.equal(await deleteChat(tx, other, id), false);
      await appendTurn(tx, other, id, "Coffee", "One coffee");
      assert.ok(await renameChat(tx, user, id, "Dinner"));
      await appendTurn(tx, user, id, "Two", "Two dosas");
      assert.equal((await listChats(tx, user))[0].title, "Dinner");
      assert.deepEqual(
        (await loadChat(tx, user, id)).map((m) => m.parts[0].text),
        ["Dosa", "One dosa", "Two", "Two dosas"],
      );
      assert.ok(await deleteChat(tx, user, id));
      assert.deepEqual(await loadChat(tx, user, id), []);
      assert.equal((await loadChat(tx, other, id)).length, 2);
      throw rollback;
    });
  } catch (e) {
    if (e !== rollback) throw e;
    console.log("History checks passed. Rolled back test data.");
  } finally {
    await close();
  }
}
check().catch((e) => {
  console.error("History check failed", e.cause?.code ?? e.code ?? e.name);
  process.exitCode = 1;
});
