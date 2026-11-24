import { OdataClient } from "@mkja/o-data";
import { defineSchema } from "@mkja/o-data/schema";

const mySchema = defineSchema({
  alias: "myservice",
  namespace: "My.Service",
  enums: {
    IncidentStatus: {
      members: {
        Active: 0,
        Resolved: 1,
        Cancelled: 2,
      },
    },
  },
  entityTypes: {
    Contact: {
      keys: ["id"],
      properties: {
        id: { kind: "primitive", type: "Edm.Guid" },
        fullName: { kind: "primitive", type: "Edm.String" },
        email: { kind: "primitive", type: "Edm.String", nullable: true },
      },
    },
    Incident: {
      keys: ["id"],
      properties: {
        id: { kind: "primitive", type: "Edm.Guid" },
        title: { kind: "primitive", type: "Edm.String" },
        status: { kind: "enum", target: "IncidentStatus" },
        createdAt: { kind: "primitive", type: "Edm.DateTimeOffset" },
      },
      navigations: {
        primaryContact: { target: "Contact", collection: false, nullable: true },
      },
    },
  },
  entitySets: {
    contacts: { entityType: "Contact" },
    incidents: {
      entityType: "Incident",
      navigationBindings: { primaryContact: "contacts" },
    },
  },
});

const client = new OdataClient(mySchema, {
  baseUrl: "https://example.com/odata/",
  transport: async (request) => {
    console.log(request.method, request.url);
    return new Response(
      JSON.stringify({
        "@odata.context": "https://example.com/odata/$metadata#incidents(id,title,status)",
        "@odata.count": 1,
        value: [
          {
            "@odata.etag": 'W/"1"',
            id: "11111111-1111-1111-1111-111111111111",
            title: "Printer jam on floor 3",
            status: "Active",
          },
        ],
      }),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      },
    );
  },
});

const res = await client.entitysets("incidents").query({
  select: ["id", "title", "status"],
  filter: (f) => f.and(f.eq("status", "Active"), f.contains("title", "Printer")),
  orderby: ["title", "asc"],
  count: true,
});

if (res.ok) {
  console.log("Count:", res.meta.count);
  console.log("Incidents:", res.data);
} else {
  console.error("OData error:", res.error.message);
}
