import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { setOwnProperty } from './config.js';
import type {
  EdmPrimitiveName,
  RuntimeKeyRef,
  RuntimeNavigationDef,
  TypeRef,
} from '../schema/types.js';

// ============================================================================
// Raw CSDL IR Types (Pass 1 & Pass 2)
// ============================================================================

export interface CsdlSchemaInfo {
  readonly namespace: string;
  readonly alias?: string;
}

export interface CsdlEnumDef {
  readonly name: string;
  readonly namespace: string;
  readonly fqn: string;
  readonly isFlags: boolean;
  readonly members: Readonly<Record<string, number>>;
}

export interface CsdlComplexTypeDef {
  readonly name: string;
  readonly namespace: string;
  readonly fqn: string;
  readonly baseType?: string;
  readonly properties: Readonly<Record<string, TypeRef>>;
  readonly navigations: Readonly<Record<string, RuntimeNavigationDef>>;
}

export interface CsdlEntityTypeDef {
  readonly name: string;
  readonly namespace: string;
  readonly fqn: string;
  readonly baseType?: string;
  readonly abstract: boolean;
  readonly keys: readonly RuntimeKeyRef[];
  readonly properties: Readonly<Record<string, TypeRef>>;
  readonly navigations: Readonly<Record<string, RuntimeNavigationDef>>;
}

export interface CsdlEntitySetDef {
  readonly name: string;
  readonly entityType: string;
  readonly navigationBindings: Readonly<Record<string, string>>;
}

export interface CsdlSingletonDef {
  readonly name: string;
  readonly entityType: string;
  readonly navigationBindings: Readonly<Record<string, string>>;
}

export interface CsdlOperationDef {
  readonly kind: 'action' | 'function';
  readonly name: string;
  readonly namespace: string;
  readonly fqn: string;
  readonly isBound: boolean;
  readonly bindingParameterName?: string;
  readonly bindingEntityType?: string;
  readonly bindingCollection: boolean;
  readonly parameters: Readonly<Record<string, TypeRef>>;
  readonly returnType?: TypeRef;
}

/**
 * Metadata preserved by Pass 2 (`filterCsdlModel`) when an ancestor type or
 * explicitly excluded type is removed so Pass 3 (`finalizeCsdlModel`) can close
 * inheritance chains and distinguish excluded types from truly dangling refs.
 */
export interface CsdlDroppedAncestors {
  readonly entityTypes: Readonly<Record<string, CsdlEntityTypeDef>>;
  readonly complexTypes: Readonly<Record<string, CsdlComplexTypeDef>>;
  readonly operations: readonly CsdlOperationDef[];
  readonly excludedComplexTypes?: ReadonlySet<string>;
  readonly excludedEnums?: ReadonlySet<string>;
}

export interface CsdlModel {
  readonly namespace: string;
  readonly alias?: string;
  readonly schemas: readonly CsdlSchemaInfo[];
  readonly enums: Readonly<Record<string, CsdlEnumDef>>;
  readonly complexTypes: Readonly<Record<string, CsdlComplexTypeDef>>;
  readonly entityTypes: Readonly<Record<string, CsdlEntityTypeDef>>;
  readonly entitySets: Readonly<Record<string, CsdlEntitySetDef>>;
  readonly singletons: Readonly<Record<string, CsdlSingletonDef>>;
  readonly actions: readonly CsdlOperationDef[];
  readonly functions: readonly CsdlOperationDef[];
  readonly actionImports: Readonly<Record<string, string>>;
  readonly functionImports: Readonly<Record<string, string>>;
  readonly droppedAncestors?: CsdlDroppedAncestors;
}

// ============================================================================
// Constants & XML Tag Shapes
// ============================================================================

const EDM_PRIMITIVE_NAMES: ReadonlySet<string> = new Set<EdmPrimitiveName>([
  'Edm.String',
  'Edm.Boolean',
  'Edm.Byte',
  'Edm.SByte',
  'Edm.Int16',
  'Edm.Int32',
  'Edm.Int64',
  'Edm.Single',
  'Edm.Double',
  'Edm.Decimal',
  'Edm.Date',
  'Edm.DateTimeOffset',
  'Edm.TimeOfDay',
  'Edm.Duration',
  'Edm.Guid',
  'Edm.Binary',
  'Edm.Stream',
  'Edm.Geography',
  'Edm.GeographyPoint',
  'Edm.GeographyLineString',
  'Edm.GeographyPolygon',
  'Edm.GeographyMultiPoint',
  'Edm.GeographyMultiLineString',
  'Edm.GeographyMultiPolygon',
  'Edm.GeographyCollection',
  'Edm.Geometry',
  'Edm.GeometryPoint',
  'Edm.GeometryLineString',
  'Edm.GeometryPolygon',
  'Edm.GeometryMultiPoint',
  'Edm.GeometryMultiLineString',
  'Edm.GeometryMultiPolygon',
  'Edm.GeometryCollection',
  'Edm.Untyped',
]);

const ARRAY_TAGS: ReadonlySet<string> = new Set([
  'DataServices',
  'Reference',
  'Include',
  'Schema',
  'EnumType',
  'Member',
  'ComplexType',
  'EntityType',
  'Key',
  'PropertyRef',
  'Property',
  'NavigationProperty',
  'Action',
  'Function',
  'Parameter',
  'ReturnType',
  'EntityContainer',
  'EntitySet',
  'Singleton',
  'NavigationPropertyBinding',
  'ActionImport',
  'FunctionImport',
]);

interface XmlAttrNode {
  [key: string]: unknown;
}

function asArray<T>(value: T | readonly T[] | undefined | null): readonly T[] {
  if (value === undefined || value === null) {
    return [];
  }
  return Array.isArray(value) ? (value as readonly T[]) : [value as T];
}

function getAttr(node: XmlAttrNode | undefined, name: string): string | undefined {
  if (!node) {
    return undefined;
  }
  const value = node[`@_${name}`];
  return typeof value === 'string' ? value : undefined;
}

function unwrapCollection(rawType: string): { readonly inner: string; readonly collection: boolean } {
  const trimmed = rawType.trim();
  if (trimmed.startsWith('Collection(') && trimmed.endsWith(')')) {
    return {
      inner: trimmed.slice('Collection('.length, -1).trim(),
      collection: true,
    };
  }
  return { inner: trimmed, collection: false };
}

function resolveFqn(
  rawName: string,
  currentNamespace: string,
  aliasToNamespace: ReadonlyMap<string, string>,
): string {
  const trimmed = rawName.trim();
  const lastDot = trimmed.lastIndexOf('.');
  if (lastDot === -1) {
    return currentNamespace ? `${currentNamespace}.${trimmed}` : trimmed;
  }
  const qualifier = trimmed.slice(0, lastDot);
  const shortName = trimmed.slice(lastDot + 1);
  if (qualifier === 'Edm') {
    return `Edm.${shortName}`;
  }
  const resolvedNs = aliasToNamespace.get(qualifier);
  if (resolvedNs !== undefined) {
    return `${resolvedNs}.${shortName}`;
  }
  return trimmed;
}

function parseNavigationTargetContainer(rawTarget: string): string {
  const trimmed = rawTarget.trim();
  const slashIdx = trimmed.lastIndexOf('/');
  const afterSlash = slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;
  const dotIdx = afterSlash.lastIndexOf('.');
  return dotIdx >= 0 ? afterSlash.slice(dotIdx + 1) : afterSlash;
}

function parseBindings(
  containerElement: XmlAttrNode,
): Readonly<Record<string, string>> {
  const bindings: Record<string, string> = {};
  for (const binding of asArray(containerElement['NavigationPropertyBinding'] as XmlAttrNode[])) {
    const bindingPath = getAttr(binding, 'Path');
    const target = getAttr(binding, 'Target');
    if (bindingPath && target) {
      bindings[bindingPath] = parseNavigationTargetContainer(target);
    }
  }
  return bindings;
}

function resolveTypeRef(
  rawType: string,
  nullableAttr: string | undefined,
  currentNamespace: string,
  aliasToNamespace: ReadonlyMap<string, string>,
  enumFqns: ReadonlySet<string>,
  complexFqns: ReadonlySet<string>,
  entityFqns: ReadonlySet<string>,
): TypeRef {
  const { inner, collection } = unwrapCollection(rawType);
  const fqn = resolveFqn(inner, currentNamespace, aliasToNamespace);
  // In CSDL, single-valued properties/params/returns default Nullable to true; collections are non-null arrays.
  const nullable = collection ? false : nullableAttr !== 'false';

  if (fqn.startsWith('Edm.')) {
    const edmType: EdmPrimitiveName = EDM_PRIMITIVE_NAMES.has(fqn)
      ? (fqn as EdmPrimitiveName)
      : 'Edm.Untyped';
    return {
      kind: 'primitive',
      type: edmType,
      nullable,
      ...(collection ? { collection: true } : {}),
    };
  }

  if (enumFqns.has(fqn)) {
    return {
      kind: 'enum',
      target: fqn,
      nullable,
      ...(collection ? { collection: true } : {}),
    };
  }

  if (entityFqns.has(fqn)) {
    return {
      kind: 'entity',
      target: fqn,
      nullable,
      ...(collection ? { collection: true } : {}),
    };
  }

  // Known complex type or external non-Edm complex fallback (verified by Pass 3).
  void complexFqns;
  return {
    kind: 'complex',
    target: fqn,
    nullable,
    ...(collection ? { collection: true } : {}),
  };
}

// ============================================================================
// Pass 1: CSDL XML -> Raw CsdlModel
// ============================================================================

/**
 * Pass 1 of the CSDL compiler.
 * Parses all `<Schema>` elements, per-schema aliases, enums (with auto-numbering),
 * complex types, entity types (keys, properties, navigations, nullability),
 * entity containers (multiple entity sets per entity type, bindings, singletons,
 * imports), and overloaded bound/unbound actions and functions.
 */
export function parseCsdl(xml: string): CsdlModel {
  if (!xml || !xml.trim()) {
    throw new Error('CSDL XML input is empty.');
  }

  const validation = XMLValidator.validate(xml);
  if (validation !== true) {
    throw new Error(
      `Invalid CSDL XML at line ${validation.err.line}:${validation.err.col}: ${validation.err.msg}`,
    );
  }

  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    removeNSPrefix: true,
    parseAttributeValue: false,
    parseTagValue: false,
    trimValues: true,
    isArray: (tagName, _jPath, _isLeafNode, isAttribute) =>
      !isAttribute && ARRAY_TAGS.has(tagName),
  });

  const parsed = parser.parse(xml) as XmlAttrNode;
  const edmx = parsed['Edmx'] as XmlAttrNode | undefined;

  const rawSchemas: XmlAttrNode[] = [];
  if (edmx) {
    for (const ds of asArray(edmx['DataServices'] as XmlAttrNode[])) {
      for (const s of asArray(ds['Schema'] as XmlAttrNode[])) {
        rawSchemas.push(s);
      }
    }
  } else if (parsed['Schema']) {
    for (const s of asArray(parsed['Schema'] as XmlAttrNode[])) {
      rawSchemas.push(s);
    }
  }

  if (rawSchemas.length === 0) {
    throw new Error('No <Schema> elements found in CSDL document.');
  }

  // Sub-pass 1a: Collect schema metadata, alias map, and declared type FQN registries.
  const aliasToNamespace = new Map<string, string>();
  const schemas: CsdlSchemaInfo[] = [];

  if (edmx) {
    for (const refNode of asArray(edmx['Reference'] as XmlAttrNode[])) {
      for (const incNode of asArray(refNode['Include'] as XmlAttrNode[])) {
        const incNs = getAttr(incNode, 'Namespace');
        const incAlias = getAttr(incNode, 'Alias');
        if (incNs && incAlias && !aliasToNamespace.has(incAlias)) {
          aliasToNamespace.set(incAlias, incNs);
        }
      }
    }
  }

  const enumFqns = new Set<string>();
  const complexFqns = new Set<string>();
  const entityFqns = new Set<string>();

  let primarySchema: CsdlSchemaInfo | undefined;

  for (const schemaNode of rawSchemas) {
    const ns = getAttr(schemaNode, 'Namespace');
    if (!ns) {
      throw new Error('<Schema> element is missing required Namespace attribute.');
    }
    const alias = getAttr(schemaNode, 'Alias');
    const info: CsdlSchemaInfo = alias !== undefined ? { namespace: ns, alias } : { namespace: ns };
    schemas.push(info);

    aliasToNamespace.set(ns, ns);
    if (alias !== undefined && alias !== '') {
      aliasToNamespace.set(alias, ns);
    }

    const containers = asArray(schemaNode['EntityContainer'] as XmlAttrNode[]);
    if (!primarySchema && containers.length > 0) {
      primarySchema = info;
    }

    for (const enumNode of asArray(schemaNode['EnumType'] as XmlAttrNode[])) {
      const name = getAttr(enumNode, 'Name');
      if (name) {
        enumFqns.add(`${ns}.${name}`);
      }
    }
    for (const complexNode of asArray(schemaNode['ComplexType'] as XmlAttrNode[])) {
      const name = getAttr(complexNode, 'Name');
      if (name) {
        complexFqns.add(`${ns}.${name}`);
      }
    }
    for (const entityNode of asArray(schemaNode['EntityType'] as XmlAttrNode[])) {
      const name = getAttr(entityNode, 'Name');
      if (name) {
        entityFqns.add(`${ns}.${name}`);
      }
    }
  }

  if (!primarySchema) {
    primarySchema = schemas[0]!;
  }

  // Sub-pass 1b: Parse all definitions and resolve all type references across schemas.
  const enums: Record<string, CsdlEnumDef> = {};
  const complexTypes: Record<string, CsdlComplexTypeDef> = {};
  const entityTypes: Record<string, CsdlEntityTypeDef> = {};
  const entitySets: Record<string, CsdlEntitySetDef> = {};
  const singletons: Record<string, CsdlSingletonDef> = {};
  const actions: CsdlOperationDef[] = [];
  const functions: CsdlOperationDef[] = [];
  const actionImports: Record<string, string> = {};
  const functionImports: Record<string, string> = {};

  for (const schemaNode of rawSchemas) {
    const ns = getAttr(schemaNode, 'Namespace')!;

    // Enums (with CSDL auto-increment starting at 0 when Value is omitted)
    for (const enumNode of asArray(schemaNode['EnumType'] as XmlAttrNode[])) {
      const name = getAttr(enumNode, 'Name');
      if (!name) {
        continue;
      }
      const fqn = `${ns}.${name}`;
      const isFlags = getAttr(enumNode, 'IsFlags') === 'true';
      const members: Record<string, number> = {};
      let nextValue = 0;

      for (const memberNode of asArray(enumNode['Member'] as XmlAttrNode[])) {
        const memberName = getAttr(memberNode, 'Name');
        if (!memberName) {
          continue;
        }
        const rawValue = getAttr(memberNode, 'Value');
        let numericValue: number;
        if (rawValue !== undefined && rawValue !== '') {
          numericValue = Number(rawValue);
          if (!Number.isInteger(numericValue)) {
            throw new Error(
              `EnumType "${fqn}" member "${memberName}" has non-integer Value "${rawValue}".`,
            );
          }
        } else {
          numericValue = nextValue;
        }
        setOwnProperty(members, memberName, numericValue);
        nextValue = numericValue + 1;
      }

      enums[fqn] = { name, namespace: ns, fqn, isFlags, members };
    }

    // ComplexTypes
    for (const complexNode of asArray(schemaNode['ComplexType'] as XmlAttrNode[])) {
      const name = getAttr(complexNode, 'Name');
      if (!name) {
        continue;
      }
      const fqn = `${ns}.${name}`;
      const rawBase = getAttr(complexNode, 'BaseType');
      const baseType = rawBase ? resolveFqn(rawBase, ns, aliasToNamespace) : undefined;

      const properties: Record<string, TypeRef> = {};
      for (const propNode of asArray(complexNode['Property'] as XmlAttrNode[])) {
        const propName = getAttr(propNode, 'Name');
        const propType = getAttr(propNode, 'Type');
        if (!propName || !propType) {
          continue;
        }
        setOwnProperty(
          properties,
          propName,
          resolveTypeRef(
            propType,
            getAttr(propNode, 'Nullable'),
            ns,
            aliasToNamespace,
            enumFqns,
            complexFqns,
            entityFqns,
          ),
        );
      }

      const navigations: Record<string, RuntimeNavigationDef> = {};
      for (const navNode of asArray(complexNode['NavigationProperty'] as XmlAttrNode[])) {
        const navName = getAttr(navNode, 'Name');
        const navType = getAttr(navNode, 'Type');
        if (!navName || !navType) {
          continue;
        }
        const { inner, collection } = unwrapCollection(navType);
        const target = resolveFqn(inner, ns, aliasToNamespace);
        const nullable = collection ? false : getAttr(navNode, 'Nullable') !== 'false';
        setOwnProperty(navigations, navName, { target, collection, nullable });
      }

      complexTypes[fqn] = {
        name,
        namespace: ns,
        fqn,
        ...(baseType !== undefined ? { baseType } : {}),
        properties,
        navigations,
      };
    }

    // EntityTypes
    for (const entityNode of asArray(schemaNode['EntityType'] as XmlAttrNode[])) {
      const name = getAttr(entityNode, 'Name');
      if (!name) {
        continue;
      }
      const fqn = `${ns}.${name}`;
      const rawBase = getAttr(entityNode, 'BaseType');
      const baseType = rawBase ? resolveFqn(rawBase, ns, aliasToNamespace) : undefined;
      const isAbstract = getAttr(entityNode, 'Abstract') === 'true';

      const properties: Record<string, TypeRef> = {};
      for (const propNode of asArray(entityNode['Property'] as XmlAttrNode[])) {
        const propName = getAttr(propNode, 'Name');
        const propType = getAttr(propNode, 'Type');
        if (!propName || !propType) {
          continue;
        }
        setOwnProperty(
          properties,
          propName,
          resolveTypeRef(
            propType,
            getAttr(propNode, 'Nullable'),
            ns,
            aliasToNamespace,
            enumFqns,
            complexFqns,
            entityFqns,
          ),
        );
      }

      const navigations: Record<string, RuntimeNavigationDef> = {};
      for (const navNode of asArray(entityNode['NavigationProperty'] as XmlAttrNode[])) {
        const navName = getAttr(navNode, 'Name');
        const navType = getAttr(navNode, 'Type');
        if (!navName || !navType) {
          continue;
        }
        const { inner, collection } = unwrapCollection(navType);
        const target = resolveFqn(inner, ns, aliasToNamespace);
        const nullable = collection ? false : getAttr(navNode, 'Nullable') !== 'false';
        setOwnProperty(navigations, navName, { target, collection, nullable });
      }

      const keys: RuntimeKeyRef[] = [];
      for (const keyNode of asArray(entityNode['Key'] as XmlAttrNode[])) {
        for (const propRef of asArray(keyNode['PropertyRef'] as XmlAttrNode[])) {
          const keyName = getAttr(propRef, 'Name');
          if (!keyName) {
            continue;
          }
          const propType = Object.hasOwn(properties, keyName) ? properties[keyName] : undefined;
          const keyPropType: TypeRef = propType
            ? { ...propType, nullable: false }
            : {
                kind: 'primitive',
                type: 'Edm.String',
                nullable: false,
              };
          keys.push({ name: keyName, type: keyPropType });
        }
      }

      entityTypes[fqn] = {
        name,
        namespace: ns,
        fqn,
        ...(baseType !== undefined ? { baseType } : {}),
        abstract: isAbstract,
        keys,
        properties,
        navigations,
      };
    }

    // Actions & Functions (preserve ALL overloads across schemas and signatures)
    const parseOperations = (
      kind: 'action' | 'function',
      nodes: readonly XmlAttrNode[],
      targetList: CsdlOperationDef[],
    ): void => {
      for (const opNode of nodes) {
        const name = getAttr(opNode, 'Name');
        if (!name) {
          continue;
        }
        const isBound = getAttr(opNode, 'IsBound') === 'true';
        const rawParams = asArray(opNode['Parameter'] as XmlAttrNode[]);

        let bindingParameterName: string | undefined;
        let bindingEntityType: string | undefined;
        let bindingCollection = false;
        let nonBindingStart = 0;

        if (isBound && rawParams.length > 0) {
          const firstParam = rawParams[0]!;
          bindingParameterName = getAttr(firstParam, 'Name');
          const rawBindingType = getAttr(firstParam, 'Type');
          if (rawBindingType) {
            const unwrapped = unwrapCollection(rawBindingType);
            bindingCollection = unwrapped.collection;
            bindingEntityType = resolveFqn(unwrapped.inner, ns, aliasToNamespace);
          }
          nonBindingStart = 1;
        }

        const parameters: Record<string, TypeRef> = {};
        for (let i = nonBindingStart; i < rawParams.length; i++) {
          const paramNode = rawParams[i]!;
          const paramName = getAttr(paramNode, 'Name');
          const paramType = getAttr(paramNode, 'Type');
          if (!paramName || !paramType) {
            continue;
          }
          setOwnProperty(
            parameters,
            paramName,
            resolveTypeRef(
              paramType,
              getAttr(paramNode, 'Nullable'),
              ns,
              aliasToNamespace,
              enumFqns,
              complexFqns,
              entityFqns,
            ),
          );
        }

        const returnNodes = asArray(opNode['ReturnType'] as XmlAttrNode[]);
        let returnType: TypeRef | undefined;
        if (returnNodes.length > 0) {
          const retNode = returnNodes[0]!;
          const retTypeAttr = getAttr(retNode, 'Type');
          if (retTypeAttr) {
            returnType = resolveTypeRef(
              retTypeAttr,
              getAttr(retNode, 'Nullable'),
              ns,
              aliasToNamespace,
              enumFqns,
              complexFqns,
              entityFqns,
            );
          }
        }

        targetList.push({
          kind,
          name,
          namespace: ns,
          fqn: `${ns}.${name}`,
          isBound,
          ...(isBound && bindingParameterName !== undefined ? { bindingParameterName } : {}),
          ...(isBound && bindingEntityType !== undefined ? { bindingEntityType } : {}),
          bindingCollection,
          parameters,
          ...(returnType !== undefined ? { returnType } : {}),
        });
      }
    };

    parseOperations('action', asArray(schemaNode['Action'] as XmlAttrNode[]), actions);
    parseOperations('function', asArray(schemaNode['Function'] as XmlAttrNode[]), functions);

    // EntityContainers
    for (const containerNode of asArray(schemaNode['EntityContainer'] as XmlAttrNode[])) {
      for (const setNode of asArray(containerNode['EntitySet'] as XmlAttrNode[])) {
        const setName = getAttr(setNode, 'Name');
        const rawEntityType = getAttr(setNode, 'EntityType');
        if (!setName || !rawEntityType) {
          continue;
        }
        entitySets[setName] = {
          name: setName,
          entityType: resolveFqn(rawEntityType, ns, aliasToNamespace),
          navigationBindings: parseBindings(setNode),
        };
      }

      for (const singletonNode of asArray(containerNode['Singleton'] as XmlAttrNode[])) {
        const singletonName = getAttr(singletonNode, 'Name');
        const rawSingletonType = getAttr(singletonNode, 'Type') ?? getAttr(singletonNode, 'EntityType');
        if (!singletonName || !rawSingletonType) {
          continue;
        }
        singletons[singletonName] = {
          name: singletonName,
          entityType: resolveFqn(rawSingletonType, ns, aliasToNamespace),
          navigationBindings: parseBindings(singletonNode),
        };
      }

      for (const aiNode of asArray(containerNode['ActionImport'] as XmlAttrNode[])) {
        const importName = getAttr(aiNode, 'Name');
        const rawAction = getAttr(aiNode, 'Action');
        if (!importName || !rawAction) {
          continue;
        }
        actionImports[importName] = resolveFqn(rawAction, ns, aliasToNamespace);
      }

      for (const fiNode of asArray(containerNode['FunctionImport'] as XmlAttrNode[])) {
        const importName = getAttr(fiNode, 'Name');
        const rawFunction = getAttr(fiNode, 'Function');
        if (!importName || !rawFunction) {
          continue;
        }
        functionImports[importName] = resolveFqn(rawFunction, ns, aliasToNamespace);
      }
    }
  }

  // Sub-pass 1c: Resolve any Key PropertyRefs referencing inherited properties along baseType chains.
  for (const [fqn, et] of Object.entries(entityTypes)) {
    if (et.keys.length === 0) {
      continue;
    }
    let changed = false;
    const resolvedKeys = et.keys.map((keyRef) => {
      if (Object.hasOwn(et.properties, keyRef.name)) {
        return keyRef;
      }
      const visited = new Set<string>([fqn]);
      let curr = et.baseType;
      while (curr && !visited.has(curr)) {
        visited.add(curr);
        const anc = entityTypes[curr];
        if (!anc) {
          break;
        }
        if (Object.hasOwn(anc.properties, keyRef.name)) {
          changed = true;
          return { name: keyRef.name, type: { ...anc.properties[keyRef.name]!, nullable: false } };
        }
        curr = anc.baseType;
      }
      return keyRef;
    });
    if (changed) {
      entityTypes[fqn] = { ...et, keys: resolvedKeys };
    }
  }

  return {
    namespace: primarySchema.namespace,
    ...(primarySchema.alias !== undefined ? { alias: primarySchema.alias } : {}),
    schemas,
    enums,
    complexTypes,
    entityTypes,
    entitySets,
    singletons,
    actions,
    functions,
    actionImports,
    functionImports,
  };
}
