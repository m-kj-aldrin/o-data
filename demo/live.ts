import { OdataClient } from "@mkja/o-data";
import { microsoft_dynamics_crm_schema } from "./generated-o-data-schema.js";
import { logRequest } from "./log-request.js";

function cookieHeader(): string {
  return [
    `CrmOwinAuth=${process.env.CrmOwinAuth ?? ""}`,
    `CrmOwinAuthC1=${process.env.CrmOwinAuthC1 ?? ""}`,
    `CrmOwinAuthC2=${process.env.CrmOwinAuthC2 ?? ""}`,
  ].join("; ");
}

const client = new OdataClient(microsoft_dynamics_crm_schema, {
  baseUrl: process.env.CRM_BASE_URL ?? "https://example.crm.dynamics.com/api/data/v9.0/",
  dialect: "dynamics",
  transport: async (request) => {
    await logRequest(request);
    request.headers.set("Cookie", cookieHeader());
    return fetch(request);
  },
});

void client;

// bun --env-file=.env live.ts
//
// const emails = await client.entitysets("emails").query({
//   select: ["subject", "description"],
//   expand: {
//     regardingobjectid_incident: { select: ["title"] },
//   },
//   filter: (f) => f.contains("subject", "Support"),
//   top: 10,
// });
// if (emails.ok) {
//   console.log(emails.data);
// } else {
//   console.error(emails.error.message);
// }
//
// const whoami = await client.function("WhoAmI");
// if (whoami.ok) {
//   console.log("UserId:", whoami.data.UserId);
// }
//
// const close = await client.action("CloseIncident", {
//   IncidentResolution: {
//     incidentid: "00000000-0000-0000-0000-000000000000",
//     subject: "Resolved",
//     timespent: 15,
//   },
//   Status: 5,
// });
// console.log("Closed:", close.ok);
