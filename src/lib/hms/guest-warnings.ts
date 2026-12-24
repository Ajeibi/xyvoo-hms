import type { SupabaseClient } from "@supabase/supabase-js";
import { emailKey, idKey, phoneKey, type GuestFieldsInput, type GuestWarning } from "@/lib/hms/guest-fields";

/*
 * Checks before a guest is saved by hand: an ID that has run out, and an ID number, phone or email
 * that another guest already has. They warn, they don't block: families share a phone, and a guest
 * may only have an old ID. Only what is new on the form is checked when an existing guest is changed.
 */

type Existing = Record<string, unknown>;
type Found = { id: string; first_name: string; last_name: string; phone: string | null; email: string | null; id_number: string | null };

/** The characters in order with anything between them, so "8031234567" finds "+234 803 123 4567". */
const loosely = (key: string) => `%${[...key].join("%")}%`;
const exactly = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export async function guestWarnings(
  service: SupabaseClient,
  p: { tenantId: string; fields: GuestFieldsInput; guestId?: string; existing?: Existing; today?: string },
): Promise<GuestWarning[]> {
  const { fields: f, existing } = p;
  const today = p.today ?? new Date().toISOString().slice(0, 10);
  const old = (k: string) => (typeof existing?.[k] === "string" ? (existing[k] as string) : "");
  const out: GuestWarning[] = [];

  const expiry = f.idExpiryDate || "";
  if (expiry && expiry < today && old("id_expiry_date").slice(0, 10) !== expiry) {
    const on = new Date(`${expiry}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
    out.push({ message: `This ID ran out on ${on}.`, guests: [] });
  }

  const find = async (column: "id_number" | "phone" | "email", pattern: string, matches: (g: Found) => boolean) => {
    let q = service.schema("hotel").from("guests").select("id,first_name,last_name,phone,email,id_number").eq("tenant_id", p.tenantId).ilike(column, pattern);
    if (p.guestId) q = q.neq("id", p.guestId);
    const { data } = await q.order("created_at").limit(50);
    return ((data ?? []) as Found[])
      .filter(matches)
      .slice(0, 3)
      .map((g) => ({ id: g.id, name: `${g.first_name} ${g.last_name}`.trim() }));
  };

  const id = idKey(f.idNumber);
  const phone = phoneKey(f.phone);
  const email = emailKey(f.email);
  const [byId, byPhone, byEmail] = await Promise.all([
    id && id !== idKey(old("id_number")) ? find("id_number", loosely(id), (g) => idKey(g.id_number) === id) : [],
    phone && phone !== phoneKey(old("phone")) ? find("phone", loosely(phone), (g) => phoneKey(g.phone) === phone) : [],
    email && email !== emailKey(old("email")) ? find("email", exactly(email), (g) => emailKey(g.email) === email) : [],
  ]);
  if (byId.length > 0) out.push({ message: "This ID number is already on your guest list:", guests: byId });
  if (byPhone.length > 0) out.push({ message: "This phone number is already on your guest list:", guests: byPhone });
  if (byEmail.length > 0) out.push({ message: "This email is already on your guest list:", guests: byEmail });
  return out;
}
