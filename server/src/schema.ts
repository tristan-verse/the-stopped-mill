import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// One row (id = 1): the whole game snapshot as JSON, written by the client
// whenever play state changes so a run survives closing the artifact.
export const gameSave = sqliteTable("game_save", {
  id: integer("id").primaryKey(),
  state: text("state").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
