import { OdataClient } from "@mkja/o-data";
import { microsoft_dynamics_crm_schema } from "./generated-o-data-schema.js";
import { logRequest } from "./log-request.js";

const CONTACT_ID = "11111111-1111-1111-1111-111111111111";
const INCIDENT_ID = "22222222-2222-2222-2222-222222222222";
const EMAIL_ID = "33333333-3333-3333-3333-333333333333";
const QUEUE_ID = "44444444-4444-4444-4444-444444444444";

async function mockDynamicsTransport(request: Request): Promise<Response> {
  await logRequest(request);
  const url = new URL(request.url);

  if (url.pathname.endsWith("/$batch")) {
    const body = [
      "--batchresponse_demo",
      "Content-Type: multipart/mixed; boundary=changesetresponse_demo",
      "",
      "--changesetresponse_demo",
      "Content-Type: application/http",
      "Content-Transfer-Encoding: binary",
      "Content-ID: 1",
      "",
      "HTTP/1.1 204 No Content",
      `OData-EntityId: https://demo.com/api/data/v9.0/contacts(${CONTACT_ID})`,
      "",
      "--changesetresponse_demo",
      "Content-Type: application/http",
      "Content-Transfer-Encoding: binary",
      "Content-ID: 2",
      "",
      "HTTP/1.1 204 No Content",
      `OData-EntityId: https://demo.com/api/data/v9.0/incidents(${INCIDENT_ID})`,
      "",
      "--changesetresponse_demo--",
      "",
      "--batchresponse_demo",
      "Content-Type: application/http",
      "Content-Transfer-Encoding: binary",
      "",
      "HTTP/1.1 200 OK",
      "Content-Type: application/json",
      "",
      JSON.stringify({
        BusinessUnitId: "55555555-5555-5555-5555-555555555555",
        UserId: "66666666-6666-6666-6666-666666666666",
        OrganizationId: "77777777-7777-7777-7777-777777777777",
      }),
      "",
      "--batchresponse_demo--",
      "",
    ].join("\r\n");

    return new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'multipart/mixed; boundary="batchresponse_demo"' },
    });
  }

  if (url.pathname.endsWith("/WhoAmI()")) {
    return Response.json({
      BusinessUnitId: "55555555-5555-5555-5555-555555555555",
      UserId: "66666666-6666-6666-6666-666666666666",
      OrganizationId: "77777777-7777-7777-7777-777777777777",
    });
  }

  if (url.pathname.includes("SendEmail")) {
    return Response.json({ Subject: "Welcome to Support" });
  }

  if (url.pathname.includes("AddToQueue")) {
    return Response.json({ QueueItemId: "88888888-8888-8888-8888-888888888888" });
  }

  if (request.method === "GET" && url.pathname.endsWith("/emails")) {
    return Response.json({
      "@odata.context": "https://demo.com/api/data/v9.0/$metadata#emails(subject,description)",
      "@odata.count": 1,
      value: [
        {
          "@odata.etag": 'W/"10"',
          subject: "Welcome to Support",
          description: "Your case has been opened.",
          regardingobjectid_incident: {
            title: "Onboard Ada",
          },
        },
      ],
    });
  }

  return new Response(null, { status: 204 });
}

const client = new OdataClient(microsoft_dynamics_crm_schema, {
  baseUrl: "https://demo.com/api/data/v9.0/",
  dialect: "dynamics",
  transport: mockDynamicsTransport,
});

// 1. Query with $select, nested $expand, typed $filter DSL, and $count
const emailsRes = await client.entitysets("emails").query({
  select: ["subject", "description"],
  expand: {
    regardingobjectid_incident: {
      select: ["title"],
    },
  },
  filter: (f) =>
    f.and(
      f.contains("subject", "Welcome"),
      f.nav("regardingobjectid_incident", (inc) => inc.eq("statecode", "Active")),
    ),
  count: true,
});

if (emailsRes.ok) {
  console.log("Emails count:", emailsRes.meta.count, "items:", emailsRes.data);
}

// 2. Single navigation @odata.bind update
const bindRes = await client.entitysets("emails").key(EMAIL_ID).update({
  regardingobjectid_incident: INCIDENT_ID,
});
console.log("Bind update ok:", bindRes.ok, "status:", bindRes.status);

// 3. Collection navigation deep insert on update
const deepNavRes = await client.entitysets("emails").key(EMAIL_ID).update({
  email_activity_parties: [
    { participationtypemask: 1, partyid_contact: CONTACT_ID },
    { participationtypemask: 1, partyid_queue: QUEUE_ID },
    { participationtypemask: 2, addressused: "support@example.com" },
  ],
});
console.log("Collection deep-insert update ok:", deepNavRes.ok);

// 4. Explicit $ref mutation
const refRes = await client
  .entitysets("emails")
  .key(EMAIL_ID)
  .navigate("regardingobjectid_incident")
  .ref.set(INCIDENT_ID);
console.log("Single $ref set ok:", refRes.ok);

// 5. Bound & unbound actions/functions (including abstract crmbaseentity tuple bind)
const sendRes = await client.entitysets("emails").key(EMAIL_ID).action("SendEmail", {
  IssueSend: true,
  TrackingToken: "CRM-001",
});
if (sendRes.ok) {
  console.log("Sent email subject:", sendRes.data.Subject);
}

const queueRes = await client.entitysets("queues").key(QUEUE_ID).action("AddToQueue", {
  Target: ["incidents", INCIDENT_ID],
});
if (queueRes.ok) {
  console.log("Queue item ID:", queueRes.data.QueueItemId);
}

const whoamiRes = await client.function("WhoAmI");
if (whoamiRes.ok) {
  console.log("WhoAmI UserId:", whoamiRes.data.UserId);
}

// 6. Typed callback $batch with b.ref(...) cross-referencing a created entity
const batchRes = await client.batch((b) => {
  const contact = b.entitysets("contacts").create({
    firstname: "Ada",
    lastname: "Lovelace",
    emailaddress1: "ada@example.com",
    statuscode: "Active",
  });
  return {
    contact,
    incident: b.entitysets("incidents").create({
      title: "Onboard Ada",
      prioritycode: "High",
      statecode: "Active",
      primarycontactid: b.ref(contact),
    }),
    whoami: b.function("WhoAmI"),
  };
});

if (batchRes.ok) {
  const { contact, incident, whoami } = batchRes.data;
  console.log("Batch contact id:", contact.ok ? contact.meta.id : contact.error.message);
  console.log("Batch incident ok:", incident.ok);
  console.log("Batch WhoAmI UserId:", whoami.ok ? whoami.data.UserId : whoami.error.message);
}
