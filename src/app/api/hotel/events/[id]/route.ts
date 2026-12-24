import { z } from "zod";
import { bodyOf, eventRoute, zCount, zDay, zId, zMoney, zName, zPaid, zPin, zSignature, zStamp, zText } from "@/lib/hms/events/api";
import { DetailsSchema, SessionsSchema } from "@/lib/hms/events/schemas";
import {
  acceptQuote, addExtra, addExtraTime, applyPackage, changeLine, declineQuote, dropHold, extendHold, finishEvent, holdDate, markLost, releaseHall, removeLine, reopenLost, sendQuote,
  setDiscount, setFollowUp, setGuests, setPaymentStages, setPlan, setSessions, setWaiting, startEvent, updateDetails,
} from "@/lib/hms/events/bookings";
import { emailQuote, quoteLink } from "@/lib/hms/events/customer";
import { EVENT_DEPARTMENTS, LOST_REASONS } from "@/lib/hms/events/shared";
import { addTask, confirmWithTasks, linkRooms, removeTask, requestStock, taskToWorkOrder } from "@/lib/hms/events/work";

/** POST /api/hotel/events/[id] - everything the events team does to a booking, except money (see ./money). */
const act = <T extends string, S extends z.ZodRawShape>(action: T, shape: S) => z.object({ action: z.literal(action), ...shape });
const pin = zPin;

const Body = z.discriminatedUnion("action", [
  act("details", { details: DetailsSchema }),
  act("sessions", { sessions: SessionsSchema, hold: z.boolean().default(false) }),
  act("hold", {}),
  act("extend_hold", { pin }),
  act("drop_hold", {}),
  act("release_hall", {}),
  act("waiting", { waiting: z.boolean() }),
  act("extra", { itemId: zId.nullable(), description: zName("what was asked for", 200), unit: zText(30), quantity: z.number().positive("Enter how many.").max(1_000_000), perGuest: z.boolean(), unitPrice: zMoney, revenue: z.enum(["hall", "food"]), approvedName: zText(120), signature: zSignature, pin }),
  act("change_line", { lineId: zId, description: zName("a description", 200), quantity: z.number().positive("Enter how many.").max(1_000_000), unitPrice: zMoney, pin }),
  act("remove_line", { lineId: zId, reason: zName("why it is being removed", 300), pin }),
  act("package", { packageId: zId }),
  act("discount", { amount: zMoney, reason: zText(300), pin }),
  act("guests", { which: z.enum(["expected", "final", "actual"]), guests: zCount.min(1, "Enter the number of guests."), pin }),
  act("extra_time", { sessionId: zId, hours: z.number().positive("Enter the extra hours.").max(48), pricePerHour: zMoney, approvedName: zText(120), signature: zSignature, pin }),
  act("payment_stages", { stages: z.array(z.object({ label: zName("a name for each payment", 60), percent: z.number().min(0).max(100), daysBefore: z.number().int().min(0).max(730).nullable() })).min(1).max(8) }),
  act("send_quote", {}),
  act("accept_quote", { quoteId: zId, name: zName("who accepted the quote"), signature: zSignature }),
  act("decline_quote", { quoteId: zId }),
  act("quote_link", { quoteId: zId }),
  act("email_quote", { quoteId: zId }),
  act("lost", { reason: z.enum(LOST_REASONS) }),
  act("reopen", {}),
  act("confirm", { pin }),
  act("start", {}),
  act("finish", {}),
  act("plan", {
    menu: z.array(z.object({ id: z.string().max(60), name: zName("the dish"), menuItemId: zId.nullable(), perGuest: z.number().min(0).max(1000), serveAt: zText(20), notes: zText(500) })).max(100),
    dietaryNotes: zText(2000),
    contacts: z.array(z.object({ name: zName("the contact's name"), role: zText(80), phone: zText(40) })).max(20),
    vendors: z.array(z.object({ name: zName("the vendor's name"), service: zText(120), phone: zText(40) })).max(40),
  }),
  act("follow_up", { on: zDay.nullable(), note: zText(500), repeatsYearly: z.boolean() }),
  act("add_task", { department: z.enum(EVENT_DEPARTMENTS), title: zName("the task", 200), dueAt: zStamp.nullable() }),
  act("remove_task", { taskId: zId }),
  act("work_order", { taskId: zId }),
  act("request_stock", { fromLocationId: zId, lines: z.array(z.object({ itemId: zId, qty: zPaid })).min(1, "Choose at least one item.").max(200) }),
  act("link_rooms", { groupId: zId.nullable(), paidBy: z.enum(["organiser", "some", "guests"]), organiserRoomIds: z.array(zId).max(500).default([]) }),
]);

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: rawId } = await params;
  const body = await bodyOf(req);
  const origin = new URL(req.url).origin;
  return eventRoute(body.slug, ["events"], async (ctx) => {
    const id = zId.parse(rawId);
    const p = Body.parse(body);
    switch (p.action) {
      case "details": await updateDetails(ctx, id, p.details); return {};
      case "sessions": await setSessions(ctx, id, p.sessions, { hold: p.hold }); return {};
      case "hold": await holdDate(ctx, id); return {};
      case "extend_hold": await extendHold(ctx, id, p.pin); return {};
      case "drop_hold": await dropHold(ctx, id); return {};
      case "release_hall": await releaseHall(ctx, id); return {};
      case "waiting": await setWaiting(ctx, id, p.waiting); return {};
      case "extra": { const { action: _a, pin: by, ...extra } = p; void _a; await addExtra(ctx, id, extra, by); return {}; }
      case "change_line": await changeLine(ctx, id, p.lineId, { description: p.description, quantity: p.quantity, unitPrice: p.unitPrice }, p.pin); return {};
      case "remove_line": await removeLine(ctx, id, p.lineId, p.reason, p.pin); return {};
      case "package": await applyPackage(ctx, id, p.packageId); return {};
      case "discount": await setDiscount(ctx, id, p.amount, p.reason, p.pin); return {};
      case "guests": await setGuests(ctx, id, p.which, p.guests, p.pin); return {};
      case "extra_time": await addExtraTime(ctx, id, { sessionId: p.sessionId, hours: p.hours, pricePerHour: p.pricePerHour, approvedName: p.approvedName, signature: p.signature }, p.pin); return {};
      case "payment_stages": await setPaymentStages(ctx, id, p.stages); return {};
      case "send_quote": return { version: await sendQuote(ctx, id) };
      case "accept_quote": await acceptQuote(ctx, id, { quoteId: p.quoteId, name: p.name, how: "staff", signature: p.signature }); return {};
      case "decline_quote": await declineQuote(ctx, id, p.quoteId); return {};
      case "quote_link": return { link: await quoteLink(ctx, id, p.quoteId, origin) };
      case "email_quote": await emailQuote(ctx, id, p.quoteId, origin); return {};
      case "lost": await markLost(ctx, id, p.reason); return {};
      case "reopen": await reopenLost(ctx, id); return {};
      case "confirm": return await confirmWithTasks(ctx, id, p.pin);
      case "start": await startEvent(ctx, id); return {};
      case "finish": await finishEvent(ctx, id); return {};
      case "plan": await setPlan(ctx, id, { menu: p.menu, dietaryNotes: p.dietaryNotes, contacts: p.contacts, vendors: p.vendors }); return {};
      case "follow_up": await setFollowUp(ctx, id, { on: p.on, note: p.note, repeatsYearly: p.repeatsYearly }); return {};
      case "add_task": await addTask(ctx, id, { department: p.department, title: p.title, dueAt: p.dueAt }); return {};
      case "remove_task": await removeTask(ctx, id, p.taskId); return {};
      case "work_order": return { workOrderId: await taskToWorkOrder(ctx, id, p.taskId) };
      case "request_stock": return { requisitionId: await requestStock(ctx, id, { fromLocationId: p.fromLocationId, lines: p.lines }) };
      case "link_rooms": await linkRooms(ctx, id, { groupId: p.groupId, paidBy: p.paidBy, organiserRoomIds: p.organiserRoomIds }); return {};
    }
  });
}
