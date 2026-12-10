import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import * as schema from "./schema";

export const Actions = {
  getSave: defineAction({
    description: "Loads the saved game snapshot, or null if no game has been saved yet.",
    request: z.object({}),
    response: z.object({ state: z.string().nullable() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.gameSave).where(eq(schema.gameSave.id, 1)).limit(1);
      return { state: rows[0]?.state ?? null };
    },
  }),

  putSave: defineAction({
    description: "Stores the current game snapshot so the run can be resumed later.",
    request: z.object({ state: z.string().min(2).max(200_000) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.gameSave)
        .values({ id: 1, state: args.state, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: schema.gameSave.id,
          set: { state: args.state, updatedAt: new Date() },
        });
      return { ok: true };
    },
  }),

  clearSave: defineAction({
    description: "Deletes the saved game snapshot, starting completely fresh.",
    request: z.object({}),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.gameSave).where(eq(schema.gameSave.id, 1));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
