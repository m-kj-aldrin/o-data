import { describe, expect, it } from 'bun:test';
import { OdataClient } from '../../src/core/client.js';
import { defineSchema } from '../../src/schema.js';
import { MockTransport, jsonResponse, noContentResponse } from '../helpers/mock-transport.js';

const dialectSchema = defineSchema({
  namespace: 'Dialect.Service',
  entityTypes: {
    Contact: {
      keys: ['contactid'],
      properties: {
        contactid: { kind: 'primitive', type: 'Edm.Guid' },
        fullname: { kind: 'primitive', type: 'Edm.String' },
      },
    },
    Ticket: {
      keys: ['ticketid'],
      properties: {
        ticketid: { kind: 'primitive', type: 'Edm.Guid' },
        title: { kind: 'primitive', type: 'Edm.String' },
      },
      navigations: {
        primary_contact: { target: 'Contact', collection: false, nullable: true },
        secondary_contact: { target: 'Contact', collection: false, nullable: true },
      },
    },
  },
  entitySets: {
    contacts: { entityType: 'Contact' },
    tickets: { entityType: 'Ticket' },
  },
});

const TICKET_ID = '22222222-2222-2222-2222-222222222222';

describe('OdataClient Dialect Presets & Overrides (Decision 7)', () => {
  it('defaults to odata-4.01 (OData-Version 4.01, patch-null, service-relative batch)', async () => {
    const transport = new MockTransport([noContentResponse()]);
    const client = new OdataClient(dialectSchema, {
      baseUrl: 'https://api.example.com/odata/',
      transport: transport.fetch,
    });

    expect(client.dialect.preset).toBe('odata-4.01');
    expect(client.dialect.odataVersion).toBe('4.01');
    expect(client.dialect.odataMaxVersion).toBe('4.01');
    expect(client.dialect.batchPathMode).toBe('service-relative');
    expect(client.dialect.nullNavMode).toBe('patch-null');

    await client.entitysets('tickets').key(TICKET_ID).update({
      title: 'Cleared',
      primary_contact: null,
    });

    expect(transport.requests).toHaveLength(1);
    const req = transport.requests[0]!;
    expect(req.method).toBe('PATCH');
    expect(req.headers['odata-version']).toBe('4.01');
    expect(req.headers['odata-maxversion']).toBe('4.01');
    expect(JSON.parse(req.body)).toEqual({
      title: 'Cleared',
      'primary_contact@odata.bind': null,
    });
  });

  it('uses odata-4.0 preset (OData-Version 4.0, delete-ref null navigation handling)', async () => {
    const transport = new MockTransport([
      noContentResponse(),
      noContentResponse(),
      noContentResponse(),
      noContentResponse(),
    ]);

    const client = new OdataClient(dialectSchema, {
      baseUrl: 'https://api.example.com/odata/',
      transport: transport.fetch,
      dialect: 'odata-4.0',
    });

    expect(client.dialect.odataVersion).toBe('4.0');
    expect(client.dialect.odataMaxVersion).toBe('4.0');
    expect(client.dialect.batchPathMode).toBe('service-relative');
    expect(client.dialect.nullNavMode).toBe('delete-ref');

    // Pure null nav update emits DELETE .../$ref without empty PATCH {}
    const r1 = await client.entitysets('tickets').key(TICKET_ID).update({
      primary_contact: null,
    });
    expect(r1.ok).toBe(true);
    expect(transport.requests).toHaveLength(1);
    expect(transport.requests[0]?.method).toBe('DELETE');
    expect(transport.requests[0]?.url).toBe(
      `https://api.example.com/odata/tickets(${TICKET_ID})/primary_contact/$ref`,
    );
    expect(transport.requests[0]?.headers['odata-version']).toBe('4.0');

    // Mixed scalar + multiple null nav updates emit PATCH followed by sequential DELETE .../$ref
    const r2 = await client.entitysets('tickets').key(TICKET_ID).update({
      title: 'Updated',
      primary_contact: null,
      secondary_contact: null,
    });
    expect(r2.ok).toBe(true);
    expect(transport.requests).toHaveLength(4);
    expect(transport.requests[1]?.method).toBe('PATCH');
    expect(JSON.parse(transport.requests[1]!.body)).toEqual({ title: 'Updated' });
    expect(transport.requests[2]?.method).toBe('DELETE');
    expect(transport.requests[2]?.url).toBe(
      `https://api.example.com/odata/tickets(${TICKET_ID})/primary_contact/$ref`,
    );
    expect(transport.requests[3]?.method).toBe('DELETE');
    expect(transport.requests[3]?.url).toBe(
      `https://api.example.com/odata/tickets(${TICKET_ID})/secondary_contact/$ref`,
    );
  });

  it('uses dynamics preset (4.0, host-relative batchPathMode, patch-null)', async () => {
    const transport = new MockTransport([noContentResponse()]);
    const client = new OdataClient(dialectSchema, {
      baseUrl: 'https://org.crm.dynamics.com/api/data/v9.2/',
      transport: transport.fetch,
      dialect: 'dynamics',
    });

    expect(client.dialect.preset).toBe('dynamics');
    expect(client.dialect.odataVersion).toBe('4.0');
    expect(client.dialect.odataMaxVersion).toBe('4.0');
    expect(client.dialect.batchPathMode).toBe('host-relative');
    expect(client.dialect.nullNavMode).toBe('patch-null');

    await client.entitysets('tickets').key(TICKET_ID).update({ primary_contact: null });
    expect(transport.requests[0]?.method).toBe('PATCH');
    expect(transport.requests[0]?.headers['odata-version']).toBe('4.0');
    expect(JSON.parse(transport.requests[0]!.body)).toEqual({
      'primary_contact@odata.bind': null,
    });
  });

  it('merges partial dialect overrides and Prefer headers across dialect, client, and operation', async () => {
    const transport = new MockTransport([
      jsonResponse({ value: [] }),
      noContentResponse(),
    ]);

    const client = new OdataClient(dialectSchema, {
      baseUrl: 'https://org.crm.dynamics.com/api/data/v9.2',
      transport: transport.fetch,
      headers: {
        Authorization: 'Bearer token-123',
        Prefer: 'odata.track-changes',
      },
      dialect: {
        preset: 'dynamics',
        odataMaxVersion: '4.01',
        nullNavMode: 'delete-ref',
        defaultHeaders: {
          Prefer: 'odata.include-annotations="*"',
          'X-Dialect': 'crm',
        },
      },
    });

    expect(client.dialect.odataVersion).toBe('4.0');
    expect(client.dialect.odataMaxVersion).toBe('4.01');
    expect(client.dialect.batchPathMode).toBe('host-relative');
    expect(client.dialect.nullNavMode).toBe('delete-ref');

    await client.entitysets('tickets').query(undefined, {
      prefer: { maxpagesize: 10 },
      headers: { Prefer: 'respond-async' },
    });

    const queryReq = transport.requests[0]!;
    expect(queryReq.headers['odata-version']).toBe('4.0');
    expect(queryReq.headers['odata-maxversion']).toBe('4.01');
    expect(queryReq.headers['x-dialect']).toBe('crm');
    expect(queryReq.headers['authorization']).toBe('Bearer token-123');
    expect(queryReq.headers['prefer']).toBe(
      'odata.include-annotations="*", odata.track-changes, odata.maxpagesize=10, respond-async',
    );

    await client.entitysets('tickets').key(TICKET_ID).update({ primary_contact: null });
    expect(transport.requests[1]?.method).toBe('DELETE');
    expect(transport.requests[1]?.url).toBe(
      `https://org.crm.dynamics.com/api/data/v9.2/tickets(${TICKET_ID})/primary_contact/$ref`,
    );
  });
});
