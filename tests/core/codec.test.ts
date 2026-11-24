import { describe, expect, test } from 'bun:test';
import {
  encodeODataUriComponent,
  formatJsonValue,
  formatKeySegment,
  formatUrlLiteral,
} from '../../src/core/codec.js';
import { getSchemaIndex, type RuntimeSchema, type TypeRef } from '../../src/schema.js';

function createCodecTestSchema(): RuntimeSchema {
  return {
    namespace: 'Example.Crm',
    alias: 'crm',
    enums: {
      Status: {
        isFlags: false,
        members: { Active: 0, Inactive: 1, Archived: 2 },
      },
      AccessFlags: {
        isFlags: true,
        members: { None: 0, Read: 1, Write: 2, Delete: 4 },
        namespace: 'Example.Auth',
      },
      PlainFlags: {
        isFlags: true,
        members: { A: 1, B: 2, AB: 3, C: 4 },
      },
    },
    complexTypes: {
      BaseAddress: {
        properties: {
          street: { kind: 'primitive', type: 'Edm.String' },
          countryCode: { kind: 'primitive', type: 'Edm.Int32' },
        },
      },
      MailingAddress: {
        baseType: 'BaseAddress',
        properties: {
          countryCode: { kind: 'primitive', type: 'Edm.String' },
          updatedOn: { kind: 'primitive', type: 'Edm.DateTimeOffset', nullable: true },
          effectiveDate: { kind: 'primitive', type: 'Edm.Date', nullable: true },
          status: { kind: 'enum', target: 'Status', nullable: true },
        },
      },
    },
    entityTypes: {
      BaseRecord: {
        abstract: true,
        keys: [{ name: 'id', type: { kind: 'primitive', type: 'Edm.Guid' } }],
        properties: {
          id: { kind: 'primitive', type: 'Edm.Guid' },
        },
        navigations: {},
      },
      Contact: {
        baseType: 'BaseRecord',
        keys: [],
        properties: {
          fullName: { kind: 'primitive', type: 'Edm.String' },
          status: { kind: 'enum', target: 'Status' },
        },
        navigations: {},
      },
      StringKeyItem: {
        keys: [{ name: 'code', type: { kind: 'primitive', type: 'Edm.String' } }],
        properties: {
          code: { kind: 'primitive', type: 'Edm.String' },
        },
        navigations: {},
      },
      NumericKeyItem: {
        keys: [{ name: 'numId', type: { kind: 'primitive', type: 'Edm.Int32' } }],
        properties: {
          numId: { kind: 'primitive', type: 'Edm.Int32' },
        },
        navigations: {},
      },
      OrderLine: {
        keys: [
          { name: 'orderId', type: { kind: 'primitive', type: 'Edm.Guid' } },
          { name: 'lineNo', type: { kind: 'primitive', type: 'Edm.Int32' } },
          { name: 'region', type: { kind: 'primitive', type: 'Edm.String' } },
        ],
        properties: {
          orderId: { kind: 'primitive', type: 'Edm.Guid' },
          lineNo: { kind: 'primitive', type: 'Edm.Int32' },
          region: { kind: 'primitive', type: 'Edm.String' },
        },
        navigations: {},
      },
      KeylessView: {
        keys: [],
        properties: {
          label: { kind: 'primitive', type: 'Edm.String' },
        },
        navigations: {},
      },
    },
    entitySets: {
      contacts: { entityType: 'Contact' },
      string_items: { entityType: 'StringKeyItem' },
      numeric_items: { entityType: 'NumericKeyItem' },
      order_lines: { entityType: 'OrderLine' },
    },
    singletons: {},
    actions: [],
    functions: [],
    actionImports: {},
    functionImports: {},
  };
}

const schema = createCodecTestSchema();
const index = getSchemaIndex(schema);

describe('encodeODataUriComponent', () => {
  test('preserves single quotes while percent-encoding spaces, slashes, %, and delimiters', () => {
    expect(encodeODataUriComponent("'O''Brien/100% test?a=1&b=2,3+4#frag'")).toBe(
      "'O''Brien%2F100%25%20test%3Fa%3D1%26b%3D2%2C3%2B4%23frag'",
    );
  });
});

describe('formatUrlLiteral', () => {
  test('formats null and rejects undefined', () => {
    expect(formatUrlLiteral(null, { kind: 'primitive', type: 'Edm.String' }, index)).toBe('null');
    expect(formatUrlLiteral(null, { kind: 'enum', target: 'Status' }, index)).toBe('null');
    expect(formatUrlLiteral(null, { kind: 'complex', target: 'MailingAddress' }, index)).toBe(
      'null',
    );
    expect(() =>
      formatUrlLiteral(undefined, { kind: 'primitive', type: 'Edm.String' }, index),
    ).toThrow(/undefined/);
  });

  test('formats Edm.String with single-quote escaping and never guesses dates or batch refs', () => {
    const strRef: TypeRef = { kind: 'primitive', type: 'Edm.String' };
    expect(formatUrlLiteral('hello', strRef, index)).toBe("'hello'");
    expect(formatUrlLiteral("O'Brien", strRef, index)).toBe("'O''Brien'");
    expect(formatUrlLiteral("''", strRef, index)).toBe("''''''");
    expect(formatUrlLiteral('2025-01-15', strRef, index)).toBe("'2025-01-15'");
    expect(formatUrlLiteral('2025-01-15T10:30:00Z', strRef, index)).toBe(
      "'2025-01-15T10:30:00Z'",
    );
    expect(formatUrlLiteral('$100 refund', strRef, index)).toBe("'$100 refund'");
    expect(() => formatUrlLiteral(123, strRef, index)).toThrow(/Edm\.String/);
  });

  test('formats Edm.Guid as unquoted UUID literal', () => {
    const guidRef: TypeRef = { kind: 'primitive', type: 'Edm.Guid' };
    const id = '123e4567-e89b-12d3-a456-426614174000';
    expect(formatUrlLiteral(id, guidRef, index)).toBe(id);
    expect(() => formatUrlLiteral('not-a-guid', guidRef, index)).toThrow(/Edm\.Guid/);
  });

  test('formats Edm.Date as unquoted YYYY-MM-DD without calling .toISOString()', () => {
    const dateRef: TypeRef = { kind: 'primitive', type: 'Edm.Date' };
    expect(formatUrlLiteral('2025-01-15', dateRef, index)).toBe('2025-01-15');
    expect(() => formatUrlLiteral(new Date('2025-01-15T00:00:00Z'), dateRef, index)).toThrow(
      /Edm\.Date/,
    );
    expect(() => formatUrlLiteral('2025-01-15T00:00:00Z', dateRef, index)).toThrow(/YYYY-MM-DD/);
    expect(() => formatUrlLiteral('2025-13-01', dateRef, index)).toThrow(/YYYY-MM-DD/);
  });

  test('formats Edm.DateTimeOffset from Date or ISO-8601 string', () => {
    const dtoRef: TypeRef = { kind: 'primitive', type: 'Edm.DateTimeOffset' };
    expect(formatUrlLiteral(new Date('2025-01-15T10:30:00Z'), dtoRef, index)).toBe(
      '2025-01-15T10:30:00.000Z',
    );
    expect(formatUrlLiteral('2025-01-15T10:30:00+02:00', dtoRef, index)).toBe(
      '2025-01-15T10:30:00+02:00',
    );
    expect(() => formatUrlLiteral(new Date('invalid'), dtoRef, index)).toThrow(/Invalid Date/);
    expect(() => formatUrlLiteral('not-a-timestamp', dtoRef, index)).toThrow(
      /Edm\.DateTimeOffset/,
    );
  });

  test('formats Edm.TimeOfDay, Edm.Duration, Edm.Boolean, Edm.Binary, spatial, and numeric types', () => {
    expect(formatUrlLiteral('09:30:00', { kind: 'primitive', type: 'Edm.TimeOfDay' }, index)).toBe(
      '09:30:00',
    );
    expect(
      formatUrlLiteral('23:59:59.1234567', { kind: 'primitive', type: 'Edm.TimeOfDay' }, index),
    ).toBe('23:59:59.1234567');
    expect(() =>
      formatUrlLiteral('25:00:00', { kind: 'primitive', type: 'Edm.TimeOfDay' }, index),
    ).toThrow();

    expect(formatUrlLiteral('PT1H30M', { kind: 'primitive', type: 'Edm.Duration' }, index)).toBe(
      "duration'PT1H30M'",
    );
    expect(formatUrlLiteral('-P2DT3H', { kind: 'primitive', type: 'Edm.Duration' }, index)).toBe(
      "duration'-P2DT3H'",
    );
    expect(() =>
      formatUrlLiteral('PT', { kind: 'primitive', type: 'Edm.Duration' }, index),
    ).toThrow();

    expect(formatUrlLiteral(true, { kind: 'primitive', type: 'Edm.Boolean' }, index)).toBe('true');
    expect(formatUrlLiteral(false, { kind: 'primitive', type: 'Edm.Boolean' }, index)).toBe(
      'false',
    );
    expect(() =>
      formatUrlLiteral('true', { kind: 'primitive', type: 'Edm.Boolean' }, index),
    ).toThrow();

    expect(formatUrlLiteral('AQID', { kind: 'primitive', type: 'Edm.Binary' }, index)).toBe(
      "binary'AQID'",
    );
    expect(formatUrlLiteral('', { kind: 'primitive', type: 'Edm.Binary' }, index)).toBe(
      "binary''",
    );

    expect(
      formatUrlLiteral('POINT(1 2)', { kind: 'primitive', type: 'Edm.GeographyPoint' }, index),
    ).toBe("geography'POINT(1 2)'");
    expect(
      formatUrlLiteral('POINT(1 2)', { kind: 'primitive', type: 'Edm.GeometryPoint' }, index),
    ).toBe("geometry'POINT(1 2)'");

    const numericTypes = [
      'Edm.Byte',
      'Edm.SByte',
      'Edm.Int16',
      'Edm.Int32',
      'Edm.Int64',
      'Edm.Single',
      'Edm.Double',
      'Edm.Decimal',
    ] as const;
    for (const numType of numericTypes) {
      expect(formatUrlLiteral(42.5, { kind: 'primitive', type: numType }, index)).toBe('42.5');
      expect(formatUrlLiteral(-0, { kind: 'primitive', type: numType }, index)).toBe('0');
      expect(() =>
        formatUrlLiteral(Number.NaN, { kind: 'primitive', type: numType }, index),
      ).toThrow(/finite/);
      expect(() =>
        formatUrlLiteral(Number.POSITIVE_INFINITY, { kind: 'primitive', type: numType }, index),
      ).toThrow(/finite/);
      expect(() => formatUrlLiteral('42', { kind: 'primitive', type: numType }, index)).toThrow(
        /number/,
      );
    }
  });

  test('formats enum literals from member names, numbers, aliases, cross-schema namespaces, and flags', () => {
    expect(formatUrlLiteral('Active', { kind: 'enum', target: 'Status' }, index)).toBe(
      "Example.Crm.Status'Active'",
    );
    expect(formatUrlLiteral(1, { kind: 'enum', target: 'crm.Status' }, index)).toBe(
      "Example.Crm.Status'Inactive'",
    );
    expect(
      formatUrlLiteral('Archived', { kind: 'enum', target: 'Example.Crm.Status' }, index),
    ).toBe("Example.Crm.Status'Archived'");

    // Cross-schema enum namespace
    expect(formatUrlLiteral('Read', { kind: 'enum', target: 'AccessFlags' }, index)).toBe(
      "Example.Auth.AccessFlags'Read'",
    );
    expect(formatUrlLiteral(0, { kind: 'enum', target: 'AccessFlags' }, index)).toBe(
      "Example.Auth.AccessFlags'None'",
    );
    expect(formatUrlLiteral(3, { kind: 'enum', target: 'AccessFlags' }, index)).toBe(
      "Example.Auth.AccessFlags'Read,Write'",
    );
    expect(formatUrlLiteral(7, { kind: 'enum', target: 'AccessFlags' }, index)).toBe(
      "Example.Auth.AccessFlags'Read,Write,Delete'",
    );
    expect(
      formatUrlLiteral('Read, Delete', { kind: 'enum', target: 'Example.Auth.AccessFlags' }, index),
    ).toBe("Example.Auth.AccessFlags'Read,Delete'");

    // Exact match takes precedence over bit decomposition when composite member exists
    expect(formatUrlLiteral(3, { kind: 'enum', target: 'PlainFlags' }, index)).toBe(
      "Example.Crm.PlainFlags'AB'",
    );
    expect(formatUrlLiteral(5, { kind: 'enum', target: 'PlainFlags' }, index)).toBe(
      "Example.Crm.PlainFlags'A,C'",
    );

    expect(() => formatUrlLiteral('Missing', { kind: 'enum', target: 'Status' }, index)).toThrow();
    expect(() => formatUrlLiteral(99, { kind: 'enum', target: 'Status' }, index)).toThrow();
    expect(() =>
      formatUrlLiteral('Active', { kind: 'enum', target: 'MissingEnum' }, index),
    ).toThrow(/Unknown enum/);
  });

  test('formats collection literals with brackets', () => {
    expect(
      formatUrlLiteral(
        ['a', "b'c"],
        { kind: 'primitive', type: 'Edm.String', collection: true },
        index,
      ),
    ).toBe("['a','b''c']");
    expect(
      formatUrlLiteral(
        ['Active', 1],
        { kind: 'enum', target: 'Status', collection: true },
        index,
      ),
    ).toBe("[Example.Crm.Status'Active',Example.Crm.Status'Inactive']");
    expect(() =>
      formatUrlLiteral('not-array', { kind: 'primitive', type: 'Edm.String', collection: true }, index),
    ).toThrow(/array/);
  });

  test('rejects non-null complex, entity, and stream literals', () => {
    expect(() =>
      formatUrlLiteral({ street: 'Main' }, { kind: 'complex', target: 'MailingAddress' }, index),
    ).toThrow(/complex/);
    expect(() =>
      formatUrlLiteral({}, { kind: 'entity', target: 'Contact' }, index),
    ).toThrow(/entity/);
    expect(() =>
      formatUrlLiteral('x', { kind: 'primitive', type: 'Edm.Stream' }, index),
    ).toThrow(/Edm\.Stream/);
  });
});

describe('formatKeySegment', () => {
  test('formats single string key with single-quote escaping and URI encoding', () => {
    expect(formatKeySegment('StringKeyItem', "O'Brien/100% test", index)).toBe(
      "('O''Brien%2F100%25%20test')",
    );
    expect(formatKeySegment('StringKeyItem', '2025-01-15', index)).toBe("('2025-01-15')");
    expect(formatKeySegment('StringKeyItem', '', index)).toBe("('')");
  });

  test('formats single GUID, numeric, inherited, and single-property object keys', () => {
    const id = '123e4567-e89b-12d3-a456-426614174000';
    expect(formatKeySegment('Contact', id, index)).toBe(`(${id})`);
    expect(formatKeySegment('crm.Contact', { id }, index)).toBe(`(${id})`);
    expect(formatKeySegment('NumericKeyItem', 42, index)).toBe('(42)');
    expect(formatKeySegment('NumericKeyItem', 0, index)).toBe('(0)');
  });

  test('formats composite keys in schema keys order with URI encoding per component', () => {
    const orderId = '123e4567-e89b-12d3-a456-426614174000';
    // Object keys intentionally passed out of schema order
    const seg = formatKeySegment(
      'OrderLine',
      { region: "US/East 'A'", lineNo: 3, orderId },
      index,
    );
    expect(seg).toBe(`(orderId=${orderId},lineNo=3,region='US%2FEast%20''A''')`);
  });

  test('throws clear errors on unknown entities, missing keys, or mismatched key counts', () => {
    expect(() => formatKeySegment('MissingEntity', '1', index)).toThrow(/Unknown entity type/);
    expect(() => formatKeySegment('KeylessView', '1', index)).toThrow(/no keys/);
    expect(() => formatKeySegment('OrderLine', '123', index)).toThrow(/3 keys/);
    expect(() =>
      formatKeySegment(
        'OrderLine',
        { orderId: '123e4567-e89b-12d3-a456-426614174000', lineNo: 1 },
        index,
      ),
    ).toThrow(/Missing key property "region"/);
    expect(() =>
      formatKeySegment(
        'OrderLine',
        {
          orderId: '123e4567-e89b-12d3-a456-426614174000',
          lineNo: 1,
          region: 'US',
          extra: 'x',
        },
        index,
      ),
    ).toThrow(/Unexpected key property "extra"/);
    expect(() => formatKeySegment('NumericKeyItem', { wrong: 1 }, index)).toThrow(
      /Unexpected key property "wrong"/,
    );
  });
});

describe('formatJsonValue', () => {
  test('formats dates, DateTimeOffset, enums, collections, and complex inheritance cleanly', () => {
    expect(
      formatJsonValue(
        new Date('2025-01-15T10:30:00Z'),
        { kind: 'primitive', type: 'Edm.DateTimeOffset' },
        index,
      ),
    ).toBe('2025-01-15T10:30:00.000Z');
    expect(
      formatJsonValue(
        '2025-01-15T10:30:00+02:00',
        { kind: 'primitive', type: 'Edm.DateTimeOffset' },
        index,
      ),
    ).toBe('2025-01-15T10:30:00+02:00');
    expect(formatJsonValue('2025-01-15', { kind: 'primitive', type: 'Edm.Date' }, index)).toBe(
      '2025-01-15',
    );
    expect(() =>
      formatJsonValue(
        new Date('2025-01-15T00:00:00Z'),
        { kind: 'primitive', type: 'Edm.Date' },
        index,
      ),
    ).toThrow(/Edm\.Date/);

    expect(formatJsonValue(1, { kind: 'enum', target: 'Status' }, index)).toBe('Inactive');
    expect(formatJsonValue('Active', { kind: 'enum', target: 'Status' }, index)).toBe('Active');
    expect(formatJsonValue(3, { kind: 'enum', target: 'AccessFlags' }, index)).toBe('Read,Write');

    expect(
      formatJsonValue(
        [new Date('2025-01-01T00:00:00Z'), '2025-01-02T00:00:00Z'],
        { kind: 'primitive', type: 'Edm.DateTimeOffset', collection: true },
        index,
      ),
    ).toEqual(['2025-01-01T00:00:00.000Z', '2025-01-02T00:00:00Z']);

    expect(
      formatJsonValue(
        {
          street: '123 Main',
          countryCode: 'US',
          updatedOn: new Date('2025-02-01T12:00:00Z'),
          effectiveDate: '2025-02-01',
          status: 0,
          '@odata.type': '#Example.Crm.MailingAddress',
          ignored: undefined,
        },
        { kind: 'complex', target: 'MailingAddress' },
        index,
      ),
    ).toEqual({
      street: '123 Main',
      countryCode: 'US',
      updatedOn: '2025-02-01T12:00:00.000Z',
      effectiveDate: '2025-02-01',
      status: 'Active',
      '@odata.type': '#Example.Crm.MailingAddress',
    });
  });
});
