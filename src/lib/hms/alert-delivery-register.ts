import { after } from "next/server";
import { registerAlertDelivery } from "@/lib/hms/alerts";
import { deliverAlert } from "@/lib/hms/alert-delivery";

/** Server start-up: lets sendAlert reach email, push and WhatsApp (see the note in alerts.ts). */
registerAlertDelivery(async (service, alert) => {
  try {
    // Email, push and WhatsApp go out once the person has their answer, so a save never waits for them.
    after(() => deliverAlert(service, alert));
  } catch {
    // Outside a request (a script or a timer) there is no answer to wait for.
    await deliverAlert(service, alert);
  }
});
