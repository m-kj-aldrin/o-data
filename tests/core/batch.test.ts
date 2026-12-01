import { describe, expect, it } from 'bun:test';
import { OdataClient } from '../../src/core/client.js';
import {
  buildBatchRequest,
  executeBatch,
  prepareBatch,
} from '../../src/core/batch.js';
import { resolveDialect } from '../../src/core/dialect.js';
import type { OperationContext } from '../../src/core/operation.js';
import { createBatchRef } from '../../src/core/payload.js';
import { defineSchema, getSchemaIndex } from '../../src/schema.js';
import {
  MockTransport,
  htmlErrorResponse,
  jsonResponse,
  noContentResponse,
  textErrorResponse,
} from '../helpers/mock-transport.js';
import {
  buildMultipartBatchBody,
  changesetResponsePart,
  httpResponsePart,
  multipartBatchResponse,
  parseMultipartBatchRequest,
} from '../helpers/multipart.js';

const testSchema = defineSchema({
  namespace: 'Support.Model',
  enums: {
    Priority: {
      members: { Low: 0, Normal: 1, High: 2 },
    },
  },
  entityTypes: {
    BaseRecord: {
      abstract: true,
      properties: {
        label: { kind: 'primitive', type: 'Edm.String', nullable: true },
      },
    },
    Contact: {
      baseType: 'BaseRecord',
      keys: ['contactid'],
      properties: {
        contactid: { kind: 'primitive', type: 'Edm.Guid' },
        fullname: { kind: 'primitive', type: 'Edm.String' },
        email: { kind: 'primitive', type: 'Edm.String', nullable: true },
      },
      navigations: {
        contact_incidents: { target: 'Incident', collection: true },
      },
    },
    Incident: {
      baseType: 'BaseRecord',
      keys: ['incidentid'],
      properties: {
        incidentid: { kind: 'primitive', type: 'Edm.Guid' },
        title: { kind: 'primitive', type: 'Edm.String' },
        priority: { kind: 'enum', target: 'Priority', nullable: true },
      },
      navigations: {
        incident_contact: { target: 'Contact', collection: false, nullable: true },
        regarding_record: { target: 'BaseRecord', collection: false, nullable: true },
      },
      entityActions: {
        Resolve: {
          parameters: {
            resolution: { kind: 'primitive', type: 'Edm.String', nullable: false },
          },
          returnType: { kind: 'primitive', type: 'Edm.Boolean' },
        },
      },
    },
    Settings: {
      keys: ['id'],
      properties: {
        id: { kind: 'primitive', type: 'Edm.String' },
        companyName: { kind: 'primitive', type: 'Edm.String' },
      },
    },
  },
  entitySets: {
    contacts: { entityType: 'Contact' },
    incidents: { entityType: 'Incident' },
  },
  singletons: {
    settings: { entityType: 'Settings' },
  },
  actions: {
    CreateVipContact: {
      isBound: false,
      parameters: {
        fullname: { kind: 'primitive', type: 'Edm.String', nullable: false },
      },
      returnType: { kind: 'entity', target: 'Contact' },
    },
    LinkContact: {
      isBound: false,
      parameters: {
        contact: { kind: 'entity', target: 'Contact', nullable: false },
      },
      returnType: { kind: 'primitive', type: 'Edm.String' },
    },
  },
  functions: {
    WhoAmI: {
      isBound: false,
      parameters: {},
      returnType: { kind: 'primitive', type: 'Edm.Guid' },
    },
  },
  actionImports: {
    CreateVipContact: 'CreateVipContact',
    LinkContact: 'LinkContact',
  },
  functionImports: {
    WhoAmI: 'WhoAmI',
  },
});

const CONTACT_ID_1 = '11111111-1111-1111-1111-111111111111';
const INCIDENT_ID_1 = '22222222-2222-2222-2222-222222222222';
const USER_GUID = '33333333-3333-3333-3333-333333333333';

function createClient(transport: MockTransport, dialect?: Parameters<typeof resolveDialect>[0]) {
  return new OdataClient(testSchema, {
    baseUrl: 'https://api.example.com/api/data/v9.0',
    transport: transport.fetch,
    ...(dialect !== undefined ? { dialect } : {}),
  });
}

describe('$batch engine — return shapes & resource delegation (Decision 3)', () => {
  it('supports named records with queries, mutations, and b.ref() bindings', async () => {
    const transport = new MockTransport([
      multipartBatchResponse([
        changesetResponsePart([
          httpResponsePart(
            201,
            {
              '@odata.context': 'https://api.example.com/api/data/v9.0/$metadata#contacts/$entity',
              '@odata.id': `https://api.example.com/api/data/v9.0/contacts(${CONTACT_ID_1})`,
              contactid: CONTACT_ID_1,
              fullname: 'Ada Lovelace',
              email: 'ada@example.com',
            },
            { contentId: '1' },
          ),
        ]),
        httpResponsePart(200, {
          '@odata.count': 1,
          value: [
            {
              '@odata.etag': 'W/"1"',
              incidentid: INCIDENT_ID_1,
              title: 'Existing Ticket',
            },
          ],
        }),
        changesetResponsePart([
          httpResponsePart(204, undefined, {
            contentId: '2',
            headers: {
              'OData-EntityId': `https://api.example.com/api/data/v9.0/incidents(${INCIDENT_ID_1})`,
            },
          }),
        ]),
      ]),
    ]);

    const client = createClient(transport);
    const res = await client.batch((b) => {
      const contact = b.entitysets('contacts').create(
        { fullname: 'Ada Lovelace', email: 'ada@example.com' },
        { prefer: { return_representation: true } },
      );
      return {
        contact,
        list: b.entitysets('incidents').query({ select: ['title'], top: 5, count: true }),
        incident: b.entitysets('incidents').create({
          title: '$100 refund',
          incident_contact: b.ref(contact),
        }),
      };
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.status).toBe(200);
    expect(res.data.contact.ok).toBe(true);
    if (res.data.contact.ok) {
      expect(res.data.contact.data.fullname).toBe('Ada Lovelace');
      expect(res.data.contact.meta.id).toContain(CONTACT_ID_1);
    }

    expect(res.data.list.ok).toBe(true);
    if (res.data.list.ok) {
      expect(res.data.list.data).toHaveLength(1);
      expect(res.data.list.data[0]?.title).toBe('Existing Ticket');
      expect(res.data.list.meta.count).toBe(1);
    }

    expect(res.data.incident.ok).toBe(true);
    if (res.data.incident.ok) {
      expect(res.data.incident.data).toBeUndefined();
      expect(res.data.incident.meta.id).toContain(INCIDENT_ID_1);
    }

    // Inspect serialized multipart request
    const recorded = transport.lastRequest()!;
    expect(recorded.method).toBe('POST');
    expect(recorded.url).toBe('https://api.example.com/api/data/v9.0/$batch');
    expect(recorded.headers['content-type']).toMatch(/^multipart\/mixed; boundary=batch_/);
    expect(recorded.headers['odata-version']).toBe('4.01');
    expect(recorded.headers['accept']).toBe('multipart/mixed');
    expect(recorded.body).toContain('\r\n');

    const parsedReq = await parseMultipartBatchRequest(recorded.request);
    expect(parsedReq.parts).toHaveLength(3);

    const cs1 = parsedReq.parts[0]!;
    expect(cs1.kind).toBe('changeset');
    if (cs1.kind === 'changeset') {
      expect(cs1.parts).toHaveLength(1);
      expect(cs1.parts[0]!.contentId).toBe('1');
      expect(cs1.parts[0]!.method).toBe('POST');
      expect(cs1.parts[0]!.url).toBe('contacts');
    }

    const q = parsedReq.parts[1]!;
    expect(q.kind).toBe('request');
    if (q.kind === 'request') {
      expect(q.method).toBe('GET');
      expect(q.url).toBe('incidents?$select=title&$top=5&$count=true');
    }

    const cs2 = parsedReq.parts[2]!;
    expect(cs2.kind).toBe('changeset');
    if (cs2.kind === 'changeset') {
      expect(cs2.parts).toHaveLength(1);
      expect(cs2.parts[0]!.contentId).toBe('2');
      const body = JSON.parse(cs2.parts[0]!.body) as Record<string, unknown>;
      // "$100 refund" stays literal; b.ref(contact) resolves to exact Content-ID "$1"
      expect(body['title']).toBe('$100 refund');
      expect(body['incident_contact@odata.bind']).toBe('$1');
    }
  });

  it('supports as const tuples, dynamic arrays, single operation return, and literal values alongside ops', async () => {
    const transport = new MockTransport([
      multipartBatchResponse([
        httpResponsePart(200, { value: USER_GUID }),
        httpResponsePart(200, { id: 'default', companyName: 'Acme Corp' }),
      ]),
      multipartBatchResponse([
        changesetResponsePart([
          httpResponsePart(204, undefined, { contentId: '1' }),
          httpResponsePart(204, undefined, { contentId: '2' }),
        ]),
      ]),
      multipartBatchResponse([
        httpResponsePart(200, { value: [] }),
      ]),
      multipartBatchResponse([
        httpResponsePart(200, { value: [{ contactid: CONTACT_ID_1, fullname: 'Ada' }] }),
      ]),
    ]);

    const client = createClient(transport);

    // 1. Tuple (as const)
    const tupleRes = await client.batch((b) => [
      b.function('WhoAmI'),
      b.singletons('settings').query(),
    ] as const);
    expect(tupleRes.ok).toBe(true);
    if (tupleRes.ok) {
      const [whoAmI, settings] = tupleRes.data;
      expect(whoAmI.ok && whoAmI.data).toBe(USER_GUID);
      expect(settings.ok && settings.data.companyName).toBe('Acme Corp');
    }

    // 2. Dynamic array
    const titles = ['Alpha', 'Beta'];
    const arrRes = await client.batch((b) =>
      titles.map((title) => b.entitysets('incidents').create({ title })),
    );
    expect(arrRes.ok).toBe(true);
    if (arrRes.ok) {
      expect(arrRes.data).toHaveLength(2);
      expect(arrRes.data[0]?.ok).toBe(true);
      expect(arrRes.data[1]?.ok).toBe(true);
    }

    // 3. Single operation return
    const singleRes = await client.batch((b) => b.entitysets('contacts').query());
    expect(singleRes.ok).toBe(true);
    if (singleRes.ok) {
      expect(singleRes.data.ok && singleRes.data.data).toEqual([]);
    }

    // 4. Preserves literal primitives/objects alongside operations
    const stamp = new Date('2026-11-23T00:00:00Z');
    const mixedRes = await client.batch((b) => ({
      tag: 'sync-run',
      count: 42,
      stamp,
      contacts: b.entitysets('contacts').query(),
    }));
    expect(mixedRes.ok).toBe(true);
    if (mixedRes.ok) {
      expect(mixedRes.data.tag).toBe('sync-run');
      expect(mixedRes.data.count).toBe(42);
      expect(mixedRes.data.stamp).toBe(stamp);
      expect(mixedRes.data.contacts.ok && mixedRes.data.contacts.data[0]?.fullname).toBe('Ada');
    }
  });

  it('wires .next() pagination on collection results inside $batch', async () => {
    const transport = new MockTransport([
      multipartBatchResponse([
        httpResponsePart(200, {
          '@odata.nextLink': 'https://api.example.com/api/data/v9.0/contacts?$skiptoken=p2',
          value: [{ contactid: CONTACT_ID_1, fullname: 'Page 1' }],
        }),
      ]),
      jsonResponse({
        value: [{ contactid: USER_GUID, fullname: 'Page 2' }],
      }),
    ]);

    const client = createClient(transport);
    const res = await client.batch((b) => ({
      contacts: b.entitysets('contacts').query({ top: 1 }),
    }));

    expect(res.ok).toBe(true);
    if (!res.ok || !res.data.contacts.ok) return;

    expect(res.data.contacts.data[0]?.fullname).toBe('Page 1');
    expect(res.data.contacts.next).toBeDefined();

    const page2 = await res.data.contacts.next!();
    expect(page2.ok).toBe(true);
    if (page2.ok) {
      expect(page2.data[0]?.fullname).toBe('Page 2');
    }
    expect(transport.requests).toHaveLength(2);
    expect(transport.requests[1]!.url).toBe(
      'https://api.example.com/api/data/v9.0/contacts?$skiptoken=p2',
    );
  });

  it('supports buildBatchRequest without invoking transport', async () => {
    const transport = new MockTransport();
    const client = createClient(transport, 'dynamics');

    const req = client.buildBatchRequest(
      (b) => ({
        list: b.entitysets('contacts').query({ top: 5 }),
        created: b.entitysets('contacts').create({ fullname: 'Grace Hopper' }),
      }),
      {
        prefer: { continue_on_error: true },
        headers: { 'X-Custom': 'batch-test' },
      },
    );

    expect(transport.requests).toHaveLength(0);
    expect(req).toBeInstanceOf(Request);
    expect(req.method).toBe('POST');
    expect(req.url).toBe('https://api.example.com/api/data/v9.0/$batch');
    expect(req.headers.get('prefer')).toContain('odata.continue-on-error');
    expect(req.headers.get('x-custom')).toBe('batch-test');
    expect(req.headers.get('odata-version')).toBe('4.0');

    const parsed = await parseMultipartBatchRequest(req);
    expect(parsed.parts).toHaveLength(2);
    expect(parsed.parts[0]!.kind).toBe('request');
    if (parsed.parts[0]!.kind === 'request') {
      expect(parsed.parts[0]!.url).toBe('/api/data/v9.0/contacts?$top=5');
    }
  });
});

describe('$batch Content-ID integrity, changesets, dialects & follow-ups', () => {
  it('never drifts Content-IDs across preceding GETs, multiple changesets, actions, $ref, and "$100 refund" strings', async () => {
    const transport = new MockTransport();
    const client = createClient(transport);

    const req = client.buildBatchRequest((b) => {
      const q1 = b.entitysets('contacts').query({ top: 2 });
      const who = b.function('WhoAmI');

      const [c1, c2] = b.changeset(() => [
        b.entitysets('contacts').create({ fullname: '$100 refund' }),
        b.action('CreateVipContact', { fullname: 'VIP User' }),
      ] as const);

      const q2 = b.entitysets('incidents').query({ top: 1 });

      const inc = b.changeset(() =>
        b.entitysets('incidents').create({
          title: '$1',
          incident_contact: b.ref(c1),
          regarding_record: b.ref(c2),
        }),
      );

      const linkRef = b.entitysets('contacts').key(CONTACT_ID_1).navigate('contact_incidents').ref.add(b.ref(inc));
      const linkAction = b.action('LinkContact', { contact: b.ref(c1) });

      return { q1, who, c1, c2, q2, inc, linkRef, linkAction };
    });

    const parsed = await parseMultipartBatchRequest(req);
    // Expected top-level parts:
    // 0: GET contacts?$top=2
    // 1: GET WhoAmI()
    // 2: changeset (c1 -> Content-ID 1, c2 -> Content-ID 2)
    // 3: GET incidents?$top=1
    // 4: changeset (inc -> Content-ID 3)
    // 5: auto-changeset (linkRef -> Content-ID 4, linkAction -> Content-ID 5)
    expect(parsed.parts).toHaveLength(6);
    expect(parsed.parts[0]!.kind).toBe('request');
    expect(parsed.parts[1]!.kind).toBe('request');
    expect(parsed.parts[2]!.kind).toBe('changeset');
    expect(parsed.parts[3]!.kind).toBe('request');
    expect(parsed.parts[4]!.kind).toBe('changeset');
    expect(parsed.parts[5]!.kind).toBe('changeset');

    const cs1 = parsed.parts[2]!;
    if (cs1.kind === 'changeset') {
      expect(cs1.parts.map((p) => p.contentId)).toEqual(['1', '2']);
      const c1Body = JSON.parse(cs1.parts[0]!.body) as Record<string, unknown>;
      expect(c1Body['fullname']).toBe('$100 refund');
    }

    const cs2 = parsed.parts[4]!;
    if (cs2.kind === 'changeset') {
      expect(cs2.parts.map((p) => p.contentId)).toEqual(['3']);
      const incBody = JSON.parse(cs2.parts[0]!.body) as Record<string, unknown>;
      expect(incBody['title']).toBe('$1');
      expect(incBody['incident_contact@odata.bind']).toBe('$1');
      expect(incBody['regarding_record@odata.bind']).toBe('$2');
    }

    const cs3 = parsed.parts[5]!;
    if (cs3.kind === 'changeset') {
      expect(cs3.parts.map((p) => p.contentId)).toEqual(['4', '5']);
      const refBody = JSON.parse(cs3.parts[0]!.body) as Record<string, unknown>;
      expect(refBody).toEqual({ '@odata.id': '$3' });
      const actBody = JSON.parse(cs3.parts[1]!.body) as Record<string, unknown>;
      expect(actBody).toEqual({ contact: { '@odata.id': '$1' } });
    }
  });

  it('keeps explicit b.changeset() isolated from adjacent auto-grouped writes', async () => {
    const transport = new MockTransport();
    const client = createClient(transport);

    const req = client.buildBatchRequest((b) => {
      const a = b.entitysets('contacts').create({ fullname: 'Auto 1' });
      const explicit = b.changeset(() => [
        b.entitysets('contacts').create({ fullname: 'CS A' }),
        b.entitysets('contacts').create({ fullname: 'CS B' }),
      ] as const);
      const c = b.entitysets('contacts').create({ fullname: 'Auto 2' });
      return { a, explicit, c };
    });

    const parsed = await parseMultipartBatchRequest(req);
    expect(parsed.parts).toHaveLength(3);
    expect(parsed.parts[0]!.kind).toBe('changeset');
    expect(parsed.parts[1]!.kind).toBe('changeset');
    expect(parsed.parts[2]!.kind).toBe('changeset');
    if (
      parsed.parts[0]!.kind === 'changeset' &&
      parsed.parts[1]!.kind === 'changeset' &&
      parsed.parts[2]!.kind === 'changeset'
    ) {
      expect(parsed.parts[0]!.parts).toHaveLength(1);
      expect(parsed.parts[1]!.parts).toHaveLength(2);
      expect(parsed.parts[2]!.parts).toHaveLength(1);
      expect(parsed.parts[2]!.parts[0]!.contentId).toBe('4');
    }
  });

  it('rejects nested changesets, GETs inside changesets, async changeset callbacks, and invalid BatchRefs', () => {
    const transport = new MockTransport();
    const client = createClient(transport);

    // Nested changeset
    expect(() =>
      client.buildBatchRequest((b) =>
        b.changeset(() => b.changeset(() => b.entitysets('contacts').create({ fullname: 'X' }))),
      ),
    ).toThrow(/nested changeset/i);

    // GET inside changeset
    expect(() =>
      client.buildBatchRequest((b) =>
        b.changeset(() => b.entitysets('contacts').query()),
      ),
    ).toThrow(/cannot be queued inside b\.changeset/i);

    // Async callback inside changeset
    expect(() =>
      client.buildBatchRequest((b) =>
        b.changeset(async () => b.entitysets('contacts').create({ fullname: 'Async' })),
      ),
    ).toThrow(/synchronous/i);

    // b.ref() pointing to operation from a different batch
    let foreignOp: ReturnType<Parameters<Parameters<typeof client.buildBatchRequest>[0]>[0]['entitysets']> extends infer C
      ? C extends { create: (...args: any[]) => infer R }
        ? R
        : never
      : never;
    client.buildBatchRequest((b) => {
      foreignOp = b.entitysets('contacts').create({ fullname: 'Foreign' }) as typeof foreignOp;
      return foreignOp;
    });
    expect(() =>
      client.buildBatchRequest((b) =>
        b.entitysets('incidents').create({
          title: 'Bad',
          incident_contact: b.ref(foreignOp as any),
        }),
      ),
    ).toThrow(/current batch/i);

    // b.ref() pointing to a GET operation (runtime guard)
    expect(() =>
      client.buildBatchRequest((b) => {
        const q = b.entitysets('contacts').query();
        return b.entitysets('incidents').create({
          title: 'Bad GET ref',
          incident_contact: b.ref(q as any),
        });
      }),
    ).toThrow(/non-changeset/i);

    // Forward BatchRef (operation queued AFTER the referencing operation)
    const context: OperationContext = {
      baseUrl: 'https://api.example.com/api/data/v9.0',
      dialect: resolveDialect('odata-4.01'),
      index: getSchemaIndex(testSchema.runtime),
      defaultHeaders: {},
      transport: transport.fetch,
    };
    expect(() =>
      buildBatchRequest(testSchema, context, (b) => {
        const holder: Record<string, unknown> = { title: 'Order' };
        const first = b.entitysets('incidents').create(holder as any);
        const second = b.entitysets('contacts').create({ fullname: 'Created Later' });
        // Mutate holder before serialization runs
        (first.operation.body as Record<string, unknown>)['incident_contact@odata.bind'] =
          createBatchRef(second, 'Contact');
        return { first, second };
      }),
    ).toThrow(/queued after/i);
  });

  it('honors dialect.batchPathMode service-relative vs host-relative (dynamics)', async () => {
    const transport = new MockTransport();

    const stdClient = createClient(transport, 'odata-4.01');
    const stdReq = stdClient.buildBatchRequest((b) => ({
      q: b.entitysets('contacts').query({ top: 5 }),
      fn: b.function('WhoAmI'),
    }));
    const stdParsed = await parseMultipartBatchRequest(stdReq);
    if (stdParsed.parts[0]!.kind === 'request' && stdParsed.parts[1]!.kind === 'request') {
      expect(stdParsed.parts[0]!.url).toBe('contacts?$top=5');
      expect(stdParsed.parts[1]!.url).toBe('WhoAmI()');
    }

    const dynClient = createClient(transport, 'dynamics');
    const dynReq = dynClient.buildBatchRequest((b) => ({
      q: b.entitysets('contacts').query({ top: 5 }),
      fn: b.function('WhoAmI'),
    }));
    const dynParsed = await parseMultipartBatchRequest(dynReq);
    if (dynParsed.parts[0]!.kind === 'request' && dynParsed.parts[1]!.kind === 'request') {
      expect(dynParsed.parts[0]!.url).toBe('/api/data/v9.0/contacts?$top=5');
      expect(dynParsed.parts[1]!.url).toBe('/api/data/v9.0/WhoAmI()');
    }

    const absClient = createClient(transport, {
      preset: 'odata-4.0',
      batchPathMode: 'absolute',
    });
    const absReq = absClient.buildBatchRequest((b) => ({
      q: b.entitysets('contacts').query({ top: 5 }),
      fn: b.function('WhoAmI'),
    }));
    const absParsed = await parseMultipartBatchRequest(absReq);
    if (absParsed.parts[0]!.kind === 'request' && absParsed.parts[1]!.kind === 'request') {
      expect(absParsed.parts[0]!.url).toBe('https://api.example.com/api/data/v9.0/contacts?$top=5');
      expect(absParsed.parts[1]!.url).toBe('https://api.example.com/api/data/v9.0/WhoAmI()');
    }
  });

  it('includes followUpOperations (odata-4.0 delete-ref) in same changeset without shifting Content-IDs or mapping extra handles', async () => {
    const transport = new MockTransport([
      multipartBatchResponse([
        changesetResponsePart([
          httpResponsePart(204, undefined, { contentId: '1' }), // PATCH incidents(...)
          httpResponsePart(204, undefined, { contentId: '2' }), // DELETE .../incident_contact/$ref
          httpResponsePart(204, undefined, { contentId: '3' }), // POST contacts
        ]),
      ]),
    ]);

    const client = createClient(transport, 'odata-4.0');
    const res = await client.batch((b) => {
      const upd = b.entitysets('incidents').key(INCIDENT_ID_1).update({
        title: 'Detached',
        incident_contact: null,
      });
      const created = b.entitysets('contacts').create({ fullname: 'After Update' });
      const linked = b.entitysets('incidents').create({
        title: 'Linked',
        incident_contact: b.ref(created),
      });
      return { upd, created, linked };
    });

    const parsedReq = await parseMultipartBatchRequest(transport.lastRequest()!.request);
    expect(parsedReq.parts).toHaveLength(1);
    const cs = parsedReq.parts[0]!;
    expect(cs.kind).toBe('changeset');
    if (cs.kind === 'changeset') {
      expect(cs.parts).toHaveLength(4);
      expect(cs.parts[0]!.method).toBe('PATCH');
      expect(cs.parts[0]!.contentId).toBe('1');
      expect(cs.parts[1]!.method).toBe('DELETE');
      expect(cs.parts[1]!.url).toBe(`incidents(${INCIDENT_ID_1})/incident_contact/$ref`);
      expect(cs.parts[1]!.contentId).toBe('2');
      expect(cs.parts[2]!.method).toBe('POST');
      expect(cs.parts[2]!.contentId).toBe('3');
      expect(cs.parts[3]!.method).toBe('POST');
      expect(cs.parts[3]!.contentId).toBe('4');
      expect(JSON.parse(cs.parts[3]!.body)['incident_contact@odata.bind']).toBe('$3');
    }

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.upd.ok).toBe(true);
      expect(res.data.created.ok).toBe(true);
    }
  });

  it('propagates followUpOperation failure when primary PATCH succeeds in batch', async () => {
    const transport = new MockTransport([
      multipartBatchResponse([
        changesetResponsePart([
          httpResponsePart(204, undefined, { contentId: '1' }),
          httpResponsePart(
            404,
            { error: { code: 'NOT_FOUND', message: 'Ref not found' } },
            { contentId: '2' },
          ),
        ]),
      ]),
    ]);

    const client = createClient(transport, 'odata-4.0');
    const res = await client.batch((b) =>
      b.entitysets('incidents').key(INCIDENT_ID_1).update({
        title: 'Still updated',
        incident_contact: null,
      }),
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.ok).toBe(false);
      if (!res.data.ok) {
        expect(res.data.status).toBe(404);
        expect(res.data.error.message).toBe('Ref not found');
      }
    }
  });
});

describe('$batch recursive multipart response parsing & error handling', () => {
  it('parses quoted and unquoted boundaries, case-insensitive Content-Type params, out-of-order Content-IDs, and 204/304 Fetch-compliant parts', async () => {
    const { body } = buildMultipartBatchBody(
      [
        httpResponsePart(304),
        changesetResponsePart(
          [
            httpResponsePart(204, undefined, {
              contentId: '2',
              headers: { 'odata-entityid': 'https://api.example.com/contacts(2)' },
            }),
            httpResponsePart(
              201,
              { contactid: CONTACT_ID_1, fullname: 'First' },
              { contentId: '1', headers: { etag: 'W/"c1"' } },
            ),
          ],
          {
            boundary: 'changesetresponse_quoted',
            quoteBoundary: true,
            contentTypePrefix: 'Multipart/Mixed',
            boundaryParamName: 'Boundary',
          },
        ),
      ],
      {
        boundary: 'batchresponse_outer+1',
        quoteBoundary: true,
        contentTypePrefix: 'MULTIPART/MIXED; charset=utf-8',
        boundaryParamName: 'BOUNDARY',
      },
    );

    const response = new Response(body, {
      status: 200,
      headers: {
        'content-type': 'MULTIPART/MIXED; charset=utf-8; BOUNDARY="batchresponse_outer+1"',
      },
    });

    const transport = new MockTransport([response]);
    const client = createClient(transport);

    const res = await client.batch((b) => ({
      settings: b.singletons('settings').query(),
      first: b.entitysets('contacts').create(
        { fullname: 'First' },
        { prefer: { return_representation: true } },
      ),
      second: b.entitysets('contacts').create({ fullname: 'Second' }),
    }));

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.data.settings.ok).toBe(true);
    if (res.data.settings.ok) {
      expect(res.data.settings.status).toBe(304);
      expect(res.data.settings.data).toBeUndefined();
    }

    // Out-of-order Content-ID: 2 arrived before Content-ID: 1, matched back cleanly!
    expect(res.data.first.ok).toBe(true);
    if (res.data.first.ok) {
      expect(res.data.first.status).toBe(201);
      expect(res.data.first.data.fullname).toBe('First');
      expect(res.data.first.meta.etag).toBe('W/"c1"');
    }

    expect(res.data.second.ok).toBe(true);
    if (res.data.second.ok) {
      expect(res.data.second.status).toBe(204);
      expect(res.data.second.data).toBeUndefined();
      expect(res.data.second.meta.id).toBe('https://api.example.com/contacts(2)');
    }
  });

  it('matches changeset parts positionally when Content-ID is omitted and handles application/http; msgtype=response', async () => {
    const rawBody = [
      '--batch_pos',
      'Content-Type: multipart/mixed; boundary=cs_pos',
      '',
      '--cs_pos',
      'Content-Type: application/http; msgtype=response',
      'Content-Transfer-Encoding: binary',
      '',
      'HTTP/1.1 201 Created',
      'Content-Type: application/json',
      '',
      JSON.stringify({ contactid: CONTACT_ID_1, fullname: 'Pos 1' }),
      '--cs_pos',
      'Content-Type: application/http; msgtype=response',
      '',
      'HTTP/1.1 204 No Content',
      'OData-EntityId: https://api.example.com/incidents(2)',
      '',
      '--cs_pos--',
      '--batch_pos--',
      '',
    ].join('\r\n');

    const transport = new MockTransport([
      new Response(rawBody, {
        status: 200,
        headers: { 'content-type': 'multipart/mixed; boundary=batch_pos' },
      }),
    ]);
    const client = createClient(transport);

    const res = await client.batch((b) => [
      b.entitysets('contacts').create(
        { fullname: 'Pos 1' },
        { prefer: { return_representation: true } },
      ),
      b.entitysets('incidents').create({ title: 'Pos 2' }),
    ] as const);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data[0].ok && res.data[0].data.fullname).toBe('Pos 1');
    expect(res.data[1].ok && res.data[1].meta.id).toBe('https://api.example.com/incidents(2)');
  });

  it('handles partial failures with continue-on-error and missing trailing parts when server aborts early', async () => {
    const transport = new MockTransport([
      multipartBatchResponse([
        httpResponsePart(404, { error: { code: 'E404', message: 'Contact missing' } }),
        httpResponsePart(200, { value: [{ incidentid: INCIDENT_ID_1, title: 'Still works' }] }),
      ]),
      multipartBatchResponse([
        httpResponsePart(400, { error: { code: 'E400', message: 'First failed' } }),
      ]),
    ]);
    const client = createClient(transport);

    // 1. continue-on-error returns both failure and subsequent success
    const partialRes = await client.batch(
      (b) => ({
        missing: b.entitysets('contacts').key(CONTACT_ID_1).query(),
        okList: b.entitysets('incidents').query(),
      }),
      { prefer: { continue_on_error: true } },
    );

    expect(partialRes.ok).toBe(true);
    if (partialRes.ok) {
      expect(partialRes.data.missing.ok).toBe(false);
      if (!partialRes.data.missing.ok) {
        expect(partialRes.data.missing.status).toBe(404);
        expect(partialRes.data.missing.error.message).toBe('Contact missing');
      }
      expect(partialRes.data.okList.ok).toBe(true);
      if (partialRes.data.okList.ok) {
        expect(partialRes.data.okList.data[0]?.title).toBe('Still works');
      }
    }

    // 2. Without continue-on-error, early server abort maps failure cleanly to trailing ops
    const abortedRes = await client.batch((b) => ({
      first: b.entitysets('contacts').key(CONTACT_ID_1).query(),
      second: b.entitysets('incidents').query(),
    }));
    expect(abortedRes.ok).toBe(true);
    if (abortedRes.ok) {
      expect(abortedRes.data.first.ok).toBe(false);
      expect(abortedRes.data.second.ok).toBe(false);
      if (!abortedRes.data.second.ok) {
        expect(abortedRes.data.second.error.code).toBe('BATCH_ABORTED');
        expect(abortedRes.data.second.error.message).toContain('First failed');
      }
    }
  });

  it('handles atomic changeset failures (single error inside multipart changeset OR top-level single HTTP error for changeset)', async () => {
    const transport = new MockTransport([
      // A: changeset multipart containing single 409 error for 3 queued operations
      multipartBatchResponse([
        changesetResponsePart([
          httpResponsePart(
            409,
            { error: { code: 'CONFLICT', message: 'Duplicate key in changeset' } },
            { contentId: '2' },
          ),
        ]),
      ]),
      // B: top-level HTTP 400 error returned in place of multipart/mixed changeset
      multipartBatchResponse([
        httpResponsePart(400, {
          error: { code: 'ROLLBACK', message: 'Entire changeset rolled back' },
        }),
      ]),
    ]);
    const client = createClient(transport);

    const resA = await client.batch((b) =>
      b.changeset(() => [
        b.entitysets('contacts').create({ fullname: 'One' }),
        b.entitysets('contacts').create({ fullname: 'Two' }),
        b.entitysets('contacts').create({ fullname: 'Three' }),
      ] as const),
    );
    expect(resA.ok).toBe(true);
    if (resA.ok) {
      for (const item of resA.data) {
        expect(item.ok).toBe(false);
        if (!item.ok) {
          expect(item.status).toBe(409);
          expect(item.error.code).toBe('CONFLICT');
          expect(item.error.message).toBe('Duplicate key in changeset');
        }
      }
    }

    const resB = await client.batch((b) => [
      b.entitysets('contacts').create({ fullname: 'One' }),
      b.entitysets('incidents').create({ title: 'Two' }),
    ] as const);
    expect(resB.ok).toBe(true);
    if (resB.ok) {
      expect(resB.data[0].ok).toBe(false);
      expect(resB.data[1].ok).toBe(false);
      if (!resB.data[0].ok && !resB.data[1].ok) {
        expect(resB.data[0].status).toBe(400);
        expect(resB.data[1].error.message).toBe('Entire changeset rolled back');
      }
    }
  });

  it('returns structured ODataFailure on outer 401/502/400 HTTP failures (never ok:true or empty results)', async () => {
    const transport = new MockTransport([
      textErrorResponse('Unauthorized bearer token', {
        status: 401,
        statusText: 'Unauthorized',
      }),
      htmlErrorResponse('<html><body>502 Bad Gateway</body></html>', {
        status: 502,
        statusText: 'Bad Gateway',
      }),
      jsonResponse(
        { error: { code: 'BAD_BATCH', message: 'Invalid $batch payload' } },
        { status: 400, statusText: 'Bad Request' },
      ),
    ]);
    const client = createClient(transport);

    const r401 = await client.batch((b) => b.entitysets('contacts').query());
    expect(r401.ok).toBe(false);
    if (!r401.ok) {
      expect(r401.status).toBe(401);
      expect(r401.error.message).toBe('Unauthorized bearer token');
      expect(r401.error.raw).toBe('Unauthorized bearer token');
    }

    const r502 = await client.batch((b) => b.entitysets('contacts').query());
    expect(r502.ok).toBe(false);
    if (!r502.ok) {
      expect(r502.status).toBe(502);
      expect(r502.error.message).toContain('502 Bad Gateway');
      expect(r502.error.raw).toBe('<html><body>502 Bad Gateway</body></html>');
    }

    const r400 = await client.batch((b) => b.entitysets('contacts').query());
    expect(r400.ok).toBe(false);
    if (!r400.ok) {
      expect(r400.status).toBe(400);
      expect(r400.error.code).toBe('BAD_BATCH');
      expect(r400.error.message).toBe('Invalid $batch payload');
      expect((r400.error as Record<string, unknown>)['error']).toBeUndefined();
    }
  });

  it('forwards AbortSignal and supports standalone prepareBatch / executeBatch helpers', async () => {
    const controller = new AbortController();
    controller.abort(new DOMException('Batch aborted', 'AbortError'));

    const transport = new MockTransport([noContentResponse(204)]);
    const context: OperationContext = {
      baseUrl: 'https://api.example.com/api/data/v9.0',
      dialect: resolveDialect('odata-4.01'),
      index: getSchemaIndex(testSchema.runtime),
      defaultHeaders: {},
      transport: transport.fetch,
    };

    const prepared = prepareBatch(testSchema, context, (b) => ({
      c: b.entitysets('contacts').create({ fullname: 'Test' }),
    }));
    expect(prepared.operations).toHaveLength(1);
    expect(prepared.operations[0]!.contentId).toBe('1');
    const mapped = prepared.mapResult(prepared.shape, [
      {
        ok: true,
        status: 204,
        statusText: 'No Content',
        headers: new Headers(),
        data: undefined,
        meta: { raw: {} },
      },
    ]);
    expect(mapped.c.ok).toBe(true);

    await expect(
      executeBatch(
        testSchema,
        context,
        (b) => b.entitysets('contacts').query(),
        { signal: controller.signal },
      ),
    ).rejects.toThrow(/aborted/i);
  });
});
