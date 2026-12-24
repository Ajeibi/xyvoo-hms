import { z } from "zod";
import { bodyOf, eventRoute, ownPhotos } from "@/lib/hms/events/api";
import { HallSchema, ItemSchema, PackageSchema, SettingsSchema } from "@/lib/hms/events/schemas";
import { deleteHall, saveEventItem, saveEventSettings, saveHall, savePackage } from "@/lib/hms/events/spaces";
import { recordAudit } from "@/lib/hms/audit";

/** POST /api/hotel/events/setup - halls, the price list, packages and the event rules. */
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save_hall"), hall: HallSchema }),
  z.object({ action: z.literal("delete_hall"), id: z.string().uuid() }),
  z.object({ action: z.literal("save_item"), item: ItemSchema }),
  z.object({ action: z.literal("save_package"), pack: PackageSchema }),
  z.object({ action: z.literal("save_settings"), settings: SettingsSchema }),
]);

export async function POST(req: Request) {
  const body = await bodyOf(req);
  return eventRoute(body.slug, ["events-settings"], async (ctx) => {
    const p = Body.parse(body);
    const log = (entityType: string, entityId: string | null, after: unknown) => recordAudit(ctx.db, { tenantId: ctx.tenantId, action: `events_${p.action}`, entityType, entityId: entityId ?? undefined, after: after as Record<string, unknown> | null });
    if (p.action === "save_hall") {
      ownPhotos(ctx, p.hall.photos);
      const id = await saveHall(ctx.db, ctx.tenantId, p.hall);
      await log("event_space", id, p.hall);
      return { id };
    }
    if (p.action === "delete_hall") {
      await deleteHall(ctx.db, ctx.tenantId, p.id);
      await log("event_space", p.id, null);
      return {};
    }
    if (p.action === "save_item") {
      const id = await saveEventItem(ctx.db, ctx.tenantId, p.item);
      await log("event_item", id, p.item);
      return { id };
    }
    if (p.action === "save_package") {
      const id = await savePackage(ctx.db, ctx.tenantId, p.pack);
      await log("event_package", id, p.pack);
      return { id };
    }
    await saveEventSettings(ctx.db, ctx.tenantId, p.settings, ctx.user!.id);
    await log("event_settings", null, p.settings);
    return {};
  });
}
