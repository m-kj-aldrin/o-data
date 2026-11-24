import type {
  EdmBinary,
  EdmDate,
  EdmDateTimeOffset,
  EdmDuration,
  EdmGuid,
  EdmNumericPrimitiveName,
  EdmTimeOfDay,
  EntityModel,
  EntityParamRef,
  FilterPropDescriptor,
  OperationModel,
  RuntimeComplexTypeDef,
  RuntimeEntitySetDef,
  RuntimeEntityTypeDef,
  RuntimeEnumDef,
  RuntimeKeyRef,
  RuntimeNavigationDef,
  RuntimeOperationDef,
  RuntimeSchema,
  RuntimeSingletonDef,
  ServiceModel,
  TypedSchema,
  TypeRef,
} from './types.js';

// ============================================================================
// Handwritten Schema Input Definition Types
// ============================================================================

export type DefineEnumInput = {
  readonly isFlags?: boolean;
  readonly members: Readonly<Record<string, number>>;
  readonly namespace?: string;
};

export type DefineNavigationInput = {
  readonly target: string;
  readonly collection?: boolean;
  readonly nullable?: boolean;
};

export type DefineComplexTypeInput = {
  readonly baseType?: string;
  readonly properties?: Readonly<Record<string, TypeRef>>;
  readonly navigations?: Readonly<Record<string, DefineNavigationInput>>;
};

export type DefineInlineOperationInput = {
  readonly namespace?: string;
  readonly bindingParameterName?: string;
  readonly parameters?: Readonly<Record<string, TypeRef>>;
  readonly returnType?: TypeRef;
};

export type DefineEntityTypeInput = {
  readonly baseType?: string;
  readonly abstract?: boolean;
  readonly keys?: readonly (string | RuntimeKeyRef)[];
  readonly properties?: Readonly<Record<string, TypeRef>>;
  readonly navigations?: Readonly<Record<string, DefineNavigationInput>>;
  readonly entityActions?: Readonly<Record<string, DefineInlineOperationInput>>;
  readonly collectionActions?: Readonly<Record<string, DefineInlineOperationInput>>;
  readonly entityFunctions?: Readonly<Record<string, DefineInlineOperationInput>>;
  readonly collectionFunctions?: Readonly<Record<string, DefineInlineOperationInput>>;
};

export type DefineEntitySetInput = {
  readonly entityType: string;
  readonly navigationBindings?: Readonly<Record<string, string>>;
};

export type DefineSingletonInput = {
  readonly entityType: string;
  readonly navigationBindings?: Readonly<Record<string, string>>;
};

export type DefineOperationInput = {
  readonly name?: string;
  readonly namespace?: string;
  readonly isBound?: boolean;
  readonly bindingParameterName?: string;
  readonly bindingEntityType?: string;
  readonly bindingCollection?: boolean;
  readonly parameters?: Readonly<Record<string, TypeRef>>;
  readonly returnType?: TypeRef;
};

export type SchemaDefinitionInput = {
  readonly namespace: string;
  readonly alias?: string;
  readonly enums?: Readonly<Record<string, DefineEnumInput>>;
  readonly complexTypes?: Readonly<Record<string, DefineComplexTypeInput>>;
  readonly entityTypes: Readonly<Record<string, DefineEntityTypeInput>>;
  readonly entitySets?: Readonly<Record<string, DefineEntitySetInput>>;
  readonly singletons?: Readonly<Record<string, DefineSingletonInput>>;
  readonly actions?: Readonly<Record<string, DefineOperationInput>>;
  readonly functions?: Readonly<Record<string, DefineOperationInput>>;
  readonly actionImports?: Readonly<Record<string, string>>;
  readonly functionImports?: Readonly<Record<string, string>>;
};

// ============================================================================
// Type-Level ServiceModel Derivation Helpers (for defineSchema)
// ============================================================================

type Override<TBase, TChild> = [keyof TBase] extends [never]
  ? TChild
  : [keyof TChild] extends [never]
    ? TBase
    : Omit<TBase, keyof TChild> & TChild;

type IsUnion<T, U = T> = T extends U ? ([U] extends [T] ? false : true) : never;

type SingleKeyFromKeys<TKeys extends Record<string, string | number>> = [keyof TKeys] extends [never]
  ? never
  : IsUnion<keyof TKeys> extends true
    ? never
    : TKeys[keyof TKeys] extends infer V extends string | number
      ? V
      : never;

type GetEnums<TDef extends SchemaDefinitionInput> = TDef extends {
  readonly enums: infer E extends Readonly<Record<string, DefineEnumInput>>;
}
  ? E
  : Record<never, never>;

type GetComplexTypes<TDef extends SchemaDefinitionInput> = TDef extends {
  readonly complexTypes: infer C extends Readonly<Record<string, DefineComplexTypeInput>>;
}
  ? C
  : Record<never, never>;

type GetEntitySets<TDef extends SchemaDefinitionInput> = TDef extends {
  readonly entitySets: infer S extends Readonly<Record<string, DefineEntitySetInput>>;
}
  ? S
  : Record<never, never>;

type GetSingletons<TDef extends SchemaDefinitionInput> = TDef extends {
  readonly singletons: infer S extends Readonly<Record<string, DefineSingletonInput>>;
}
  ? S
  : Record<never, never>;

type GetActions<TDef extends SchemaDefinitionInput> = TDef extends {
  readonly actions: infer A extends Readonly<Record<string, DefineOperationInput>>;
}
  ? A
  : Record<never, never>;

type GetFunctions<TDef extends SchemaDefinitionInput> = TDef extends {
  readonly functions: infer F extends Readonly<Record<string, DefineOperationInput>>;
}
  ? F
  : Record<never, never>;

type GetAlias<TDef extends SchemaDefinitionInput> = TDef extends {
  readonly alias: infer A extends string;
}
  ? A
  : never;

type StripQualifier<
  TName extends string,
  TNs extends string,
  TAlias extends string
> = TName extends `${TNs}.${infer Short}`
  ? Short
  : [TAlias] extends [never]
    ? TName
    : TName extends `${TAlias}.${infer Short}`
      ? Short
      : TName;

type ResolveTargetKey<
  TDef extends SchemaDefinitionInput,
  TName extends string,
  TMap extends Readonly<Record<string, unknown>>
> = TName extends keyof TMap & string
  ? TName
  : StripQualifier<TName, TDef['namespace'], GetAlias<TDef>> extends infer Short extends keyof TMap & string
    ? Short
    : TName;

type PrimitiveOutputType<TType extends string> = TType extends 'Edm.String' | 'Edm.Stream'
  ? string
  : TType extends 'Edm.Boolean'
    ? boolean
    : TType extends EdmNumericPrimitiveName
      ? number
      : TType extends 'Edm.Date'
        ? EdmDate
        : TType extends 'Edm.DateTimeOffset'
          ? EdmDateTimeOffset
          : TType extends 'Edm.TimeOfDay'
            ? EdmTimeOfDay
            : TType extends 'Edm.Duration'
              ? EdmDuration
              : TType extends 'Edm.Guid'
                ? EdmGuid
                : TType extends 'Edm.Binary'
                  ? EdmBinary
                  : unknown;

type PrimitiveInputType<TType extends string> = TType extends 'Edm.DateTimeOffset'
  ? Date | EdmDateTimeOffset
  : PrimitiveOutputType<TType>;

type EnumOutputType<TEnum extends DefineEnumInput> = TEnum extends { readonly isFlags: true }
  ? string
  : keyof TEnum['members'] & string;

type EnumInputType<TEnum extends DefineEnumInput> = TEnum extends { readonly isFlags: true }
  ? (keyof TEnum['members'] & string) | number | (string & {})
  : (keyof TEnum['members'] & string) | TEnum['members'][keyof TEnum['members']];

type WrapOutputRef<TRef extends TypeRef, TBase> = TRef extends { readonly collection: true }
  ? TRef extends { readonly nullable: true }
    ? TBase[] | null
    : TBase[]
  : TRef extends { readonly nullable: true }
    ? TBase | null
    : TBase;

type WrapInputRef<TRef extends TypeRef, TBase> = TRef extends { readonly collection: true }
  ? TRef extends { readonly nullable: true }
    ? readonly TBase[] | null
    : readonly TBase[]
  : TRef extends { readonly nullable: true }
    ? TBase | null
    : TBase;

// Depth cap avoids TS2589 on self-referential complex types while allowing nested complex graphs.
type NextDepth<TDepth extends readonly unknown[]> = readonly [unknown, ...TDepth];

type ComplexPropertiesOf<
  TDef extends SchemaDefinitionInput,
  TName extends string,
  TMode extends 'output' | 'input',
  TVisited extends string = never,
  TDepth extends readonly unknown[] = []
> = TDepth['length'] extends 4
  ? Record<string, unknown>
  : TName extends TVisited
    ? Record<string, unknown>
    : TName extends keyof GetComplexTypes<TDef>
      ? GetComplexTypes<TDef>[TName] extends infer C extends DefineComplexTypeInput
        ? C extends { readonly baseType: infer TBase extends string }
          ? Override<
              ComplexPropertiesOf<
                TDef,
                ResolveTargetKey<TDef, TBase, GetComplexTypes<TDef>>,
                TMode,
                TVisited | TName,
                TDepth
              >,
              OwnComplexProperties<TDef, C, TMode, NextDepth<TDepth>>
            >
          : OwnComplexProperties<TDef, C, TMode, NextDepth<TDepth>>
        : Record<string, unknown>
      : Record<string, unknown>;

type OwnComplexProperties<
  TDef extends SchemaDefinitionInput,
  C extends DefineComplexTypeInput,
  TMode extends 'output' | 'input',
  TDepth extends readonly unknown[]
> = C extends { readonly properties: infer P extends Readonly<Record<string, TypeRef>> }
  ? {
      readonly [K in keyof P]: TMode extends 'output'
        ? ResolveValueOutput<TDef, P[K], TDepth>
        : ResolveValueInput<TDef, P[K], TDepth>;
    }
  : Record<never, never>;

type ResolveValueOutput<
  TDef extends SchemaDefinitionInput,
  TRef extends TypeRef,
  TDepth extends readonly unknown[] = []
> = TRef extends { readonly kind: 'primitive'; readonly type: infer P extends string }
  ? WrapOutputRef<TRef, PrimitiveOutputType<P>>
  : TRef extends { readonly kind: 'enum'; readonly target: infer TTarget extends string }
    ? ResolveTargetKey<TDef, TTarget, GetEnums<TDef>> extends infer EKey extends keyof GetEnums<TDef> & string
      ? GetEnums<TDef>[EKey] extends infer TEnum extends DefineEnumInput
        ? WrapOutputRef<TRef, EnumOutputType<TEnum>>
        : WrapOutputRef<TRef, string>
      : WrapOutputRef<TRef, string>
    : TRef extends { readonly kind: 'complex'; readonly target: infer TTarget extends string }
      ? WrapOutputRef<
          TRef,
          ComplexPropertiesOf<
            TDef,
            ResolveTargetKey<TDef, TTarget, GetComplexTypes<TDef>>,
            'output',
            never,
            TDepth
          >
        >
      : TRef extends { readonly kind: 'entity'; readonly target: infer TTarget extends string }
        ? WrapOutputRef<
            TRef,
            ResolveEntityProperties<
              TDef,
              ResolveTargetKey<TDef, TTarget, TDef['entityTypes']>,
              'output'
            >
          >
        : unknown;

type ResolveValueInput<
  TDef extends SchemaDefinitionInput,
  TRef extends TypeRef,
  TDepth extends readonly unknown[] = []
> = TRef extends { readonly kind: 'primitive'; readonly type: infer P extends string }
  ? WrapInputRef<TRef, PrimitiveInputType<P>>
  : TRef extends { readonly kind: 'enum'; readonly target: infer TTarget extends string }
    ? ResolveTargetKey<TDef, TTarget, GetEnums<TDef>> extends infer EKey extends keyof GetEnums<TDef> & string
      ? GetEnums<TDef>[EKey] extends infer TEnum extends DefineEnumInput
        ? WrapInputRef<TRef, EnumInputType<TEnum>>
        : WrapInputRef<TRef, string | number>
      : WrapInputRef<TRef, string | number>
    : TRef extends { readonly kind: 'complex'; readonly target: infer TTarget extends string }
      ? WrapInputRef<
          TRef,
          ComplexPropertiesOf<
            TDef,
            ResolveTargetKey<TDef, TTarget, GetComplexTypes<TDef>>,
            'input',
            never,
            TDepth
          >
        >
      : TRef extends { readonly kind: 'entity'; readonly target: infer TTarget extends string }
        ? ResolveTargetKey<TDef, TTarget, TDef['entityTypes']> extends infer ETarget extends keyof TDef['entityTypes'] & string
          ? WrapInputRef<
              TRef,
              EntityParamRef<
                ETarget,
                ResolveEntityParamKey<TDef, ETarget>,
                ResolveEntityProperties<TDef, ETarget, 'input'>
              >
            >
          : WrapInputRef<TRef, EntityParamRef<TTarget>>
        : unknown;

type ResolveFilterPropKind<TRef extends TypeRef> = TRef extends {
  readonly kind: 'primitive';
  readonly type: infer P extends string;
}
  ? P extends 'Edm.String'
    ? 'string'
    : P extends EdmNumericPrimitiveName
      ? 'number'
      : P extends 'Edm.Boolean'
        ? 'boolean'
        : P extends 'Edm.Date'
          ? 'date'
          : P extends 'Edm.DateTimeOffset'
            ? 'datetimeoffset'
            : P extends 'Edm.TimeOfDay'
              ? 'timeofday'
              : P extends 'Edm.Duration'
                ? 'duration'
                : P extends 'Edm.Guid'
                  ? 'guid'
                  : P extends 'Edm.Binary'
                    ? 'binary'
                    : 'untyped'
  : TRef extends { readonly kind: 'enum' }
    ? 'enum'
    : TRef extends { readonly kind: 'complex' }
      ? 'complex'
      : 'untyped';

type ResolveFilterPropInput<
  TDef extends SchemaDefinitionInput,
  TRef extends TypeRef
> = TRef extends { readonly kind: 'primitive'; readonly type: infer P extends string }
  ? TRef extends { readonly collection: true }
    ? readonly PrimitiveInputType<P>[]
    : PrimitiveInputType<P>
  : TRef extends { readonly kind: 'enum'; readonly target: infer TTarget extends string }
    ? ResolveTargetKey<TDef, TTarget, GetEnums<TDef>> extends infer EKey extends keyof GetEnums<TDef> & string
      ? GetEnums<TDef>[EKey] extends infer TEnum extends DefineEnumInput
        ? TRef extends { readonly collection: true }
          ? readonly EnumInputType<TEnum>[]
          : EnumInputType<TEnum>
        : string | number
      : string | number
    : TRef extends { readonly kind: 'complex'; readonly target: infer TTarget extends string }
      ? ComplexPropertiesOf<
          TDef,
          ResolveTargetKey<TDef, TTarget, GetComplexTypes<TDef>>,
          'input'
        > extends infer CShape
        ? TRef extends { readonly collection: true }
          ? readonly CShape[]
          : CShape
        : unknown
      : unknown;

type ResolveFilterPropDescriptor<
  TDef extends SchemaDefinitionInput,
  TRef extends TypeRef
> = FilterPropDescriptor<
  ResolveFilterPropKind<TRef>,
  ResolveFilterPropInput<TDef, TRef>,
  TRef extends { readonly nullable: true } ? true : false
>;

type OwnEntityProperties<
  TDef extends SchemaDefinitionInput,
  E extends DefineEntityTypeInput,
  TMode extends 'output' | 'input'
> = E extends { readonly properties: infer P extends Readonly<Record<string, TypeRef>> }
  ? {
      readonly [K in keyof P]: TMode extends 'output'
        ? ResolveValueOutput<TDef, P[K]>
        : ResolveValueInput<TDef, P[K]>;
    }
  : Record<never, never>;

type ResolveEntityProperties<
  TDef extends SchemaDefinitionInput,
  TName extends string,
  TMode extends 'output' | 'input',
  TVisited extends string = never
> = TName extends TVisited
  ? Record<never, never>
  : TName extends keyof TDef['entityTypes']
    ? TDef['entityTypes'][TName] extends infer E extends DefineEntityTypeInput
      ? E extends { readonly baseType: infer TBase extends string }
        ? Override<
            ResolveEntityProperties<
              TDef,
              ResolveTargetKey<TDef, TBase, TDef['entityTypes']>,
              TMode,
              TVisited | TName
            >,
            OwnEntityProperties<TDef, E, TMode>
          >
        : OwnEntityProperties<TDef, E, TMode>
      : Record<never, never>
    : Record<never, never>;

type OwnEntityFilterProps<
  TDef extends SchemaDefinitionInput,
  E extends DefineEntityTypeInput
> = E extends { readonly properties: infer P extends Readonly<Record<string, TypeRef>> }
  ? {
      readonly [K in keyof P]: ResolveFilterPropDescriptor<TDef, P[K]>;
    }
  : Record<never, never>;

type ResolveEntityFilterProps<
  TDef extends SchemaDefinitionInput,
  TName extends string,
  TVisited extends string = never
> = TName extends TVisited
  ? Record<never, never>
  : TName extends keyof TDef['entityTypes']
    ? TDef['entityTypes'][TName] extends infer E extends DefineEntityTypeInput
      ? E extends { readonly baseType: infer TBase extends string }
        ? Override<
            ResolveEntityFilterProps<
              TDef,
              ResolveTargetKey<TDef, TBase, TDef['entityTypes']>,
              TVisited | TName
            >,
            OwnEntityFilterProps<TDef, E>
          >
        : OwnEntityFilterProps<TDef, E>
      : Record<never, never>
    : Record<never, never>;

type OwnEntityNavigations<
  TDef extends SchemaDefinitionInput,
  E extends DefineEntityTypeInput
> = E extends { readonly navigations: infer N extends Readonly<Record<string, DefineNavigationInput>> }
  ? {
      readonly [K in keyof N]: {
        readonly target: ResolveTargetKey<TDef, N[K]['target'], TDef['entityTypes']>;
        readonly collection: N[K] extends { readonly collection: true } ? true : false;
        readonly nullable: N[K] extends { readonly nullable: true } ? true : false;
      };
    }
  : Record<never, never>;

type ResolveEntityNavigations<
  TDef extends SchemaDefinitionInput,
  TName extends string,
  TVisited extends string = never
> = TName extends TVisited
  ? Record<never, never>
  : TName extends keyof TDef['entityTypes']
    ? TDef['entityTypes'][TName] extends infer E extends DefineEntityTypeInput
      ? E extends { readonly baseType: infer TBase extends string }
        ? Override<
            ResolveEntityNavigations<
              TDef,
              ResolveTargetKey<TDef, TBase, TDef['entityTypes']>,
              TVisited | TName
            >,
            OwnEntityNavigations<TDef, E>
          >
        : OwnEntityNavigations<TDef, E>
      : Record<never, never>
    : Record<never, never>;

type ExtractKeyScalar<T> = Extract<Exclude<T, null | undefined>, string | number> extends infer K extends
  string | number
  ? [K] extends [never]
    ? string
    : K
  : string;

type ResolveEntityKeys<
  TDef extends SchemaDefinitionInput,
  TName extends string,
  TVisited extends string = never
> = TName extends TVisited
  ? Record<never, never>
  : TName extends keyof TDef['entityTypes']
    ? TDef['entityTypes'][TName] extends infer E extends DefineEntityTypeInput
      ? E extends { readonly keys: readonly string[] }
        ? {
            readonly [K in E['keys'][number]]: K extends keyof ResolveEntityProperties<TDef, TName, 'output'>
              ? ExtractKeyScalar<ResolveEntityProperties<TDef, TName, 'output'>[K]>
              : string;
          }
        : E extends { readonly keys: readonly RuntimeKeyRef[] }
          ? {
              readonly [Item in E['keys'][number] as Item['name']]: ExtractKeyScalar<
                ResolveValueOutput<TDef, Item['type']>
              >;
            }
          : E extends { readonly baseType: infer TBase extends string }
          ? ResolveEntityKeys<
              TDef,
              ResolveTargetKey<TDef, TBase, TDef['entityTypes']>,
              TVisited | TName
            > extends infer BaseKeys extends Record<string, string | number>
            ? [keyof BaseKeys] extends [never]
              ? 'id' extends keyof ResolveEntityProperties<TDef, TName, 'output'>
                ? { readonly id: ExtractKeyScalar<ResolveEntityProperties<TDef, TName, 'output'>['id']> }
                : Record<never, never>
              : BaseKeys
            : Record<never, never>
          : 'id' extends keyof ResolveEntityProperties<TDef, TName, 'output'>
            ? { readonly id: ExtractKeyScalar<ResolveEntityProperties<TDef, TName, 'output'>['id']> }
            : Record<never, never>
      : Record<never, never>
    : Record<never, never>;

type ResolveEntityParamKey<
  TDef extends SchemaDefinitionInput,
  TName extends string
> = ResolveEntityKeys<TDef, TName> extends infer TKeys extends Record<string, string | number>
  ? [SingleKeyFromKeys<TKeys>] extends [never]
    ? TKeys
    : SingleKeyFromKeys<TKeys>
  : string | number;

type RequiredParamKeys<TParams extends Readonly<Record<string, TypeRef>>> = {
  [K in keyof TParams]: TParams[K] extends { readonly nullable: true } ? never : K;
}[keyof TParams];

type OptionalParamKeys<TParams extends Readonly<Record<string, TypeRef>>> = {
  [K in keyof TParams]: TParams[K] extends { readonly nullable: true } ? K : never;
}[keyof TParams];

type BuildParamsObject<
  TDef extends SchemaDefinitionInput,
  TParams extends Readonly<Record<string, TypeRef>>
> = [keyof TParams] extends [never]
  ? Record<never, never>
  : [OptionalParamKeys<TParams>] extends [never]
    ? { readonly [K in RequiredParamKeys<TParams>]: ResolveValueInput<TDef, TParams[K]> }
    : [RequiredParamKeys<TParams>] extends [never]
      ? { readonly [K in OptionalParamKeys<TParams>]?: ResolveValueInput<TDef, TParams[K]> }
      : { readonly [K in RequiredParamKeys<TParams>]: ResolveValueInput<TDef, TParams[K]> } & {
          readonly [K in OptionalParamKeys<TParams>]?: ResolveValueInput<TDef, TParams[K]>;
        };

type BuildOperationModel<
  TDef extends SchemaDefinitionInput,
  TOp extends {
    readonly parameters?: Readonly<Record<string, TypeRef>>;
    readonly returnType?: TypeRef;
  }
> = OperationModel<
  TOp extends { readonly parameters: infer P extends Readonly<Record<string, TypeRef>> }
    ? BuildParamsObject<TDef, P>
    : Record<never, never>,
  TOp extends { readonly returnType: infer R extends TypeRef }
    ? ResolveValueOutput<TDef, R>
    : void
>;

type IsOpBound<TOp extends DefineOperationInput> = TOp extends { readonly isBound: false }
  ? false
  : TOp extends { readonly isBound: true }
    ? true
    : TOp extends { readonly bindingEntityType: string }
      ? true
      : false;

type OpNameOf<K extends string, TOp> = TOp extends { readonly name: infer N extends string } ? N : K;

type TopLevelBoundOpsFor<
  TDef extends SchemaDefinitionInput,
  TOps extends Readonly<Record<string, DefineOperationInput>>,
  TEntityName extends string,
  TIsCollection extends boolean
> = {
  readonly [K in keyof TOps & string as IsOpBound<TOps[K]> extends true
    ? TOps[K] extends { readonly bindingEntityType: infer B extends string }
      ? ResolveTargetKey<TDef, B, TDef['entityTypes']> extends TEntityName
        ? (TOps[K] extends { readonly bindingCollection: true } ? true : false) extends TIsCollection
          ? OpNameOf<K, TOps[K]>
          : never
        : never
      : never
    : never]: BuildOperationModel<TDef, TOps[K]>;
};

type InlineBoundOpsFor<
  TDef extends SchemaDefinitionInput,
  E extends DefineEntityTypeInput,
  TField extends 'entityActions' | 'collectionActions' | 'entityFunctions' | 'collectionFunctions'
> = E extends { readonly [P in TField]: infer M extends Readonly<Record<string, DefineInlineOperationInput>> }
  ? { readonly [K in keyof M & string]: BuildOperationModel<TDef, M[K]> }
  : Record<never, never>;

type ResolveEntityBoundOps<
  TDef extends SchemaDefinitionInput,
  TName extends string,
  TOps extends Readonly<Record<string, DefineOperationInput>>,
  TField extends 'entityActions' | 'collectionActions' | 'entityFunctions' | 'collectionFunctions',
  TIsCollection extends boolean,
  TVisited extends string = never
> = TName extends TVisited
  ? Record<never, never>
  : TName extends keyof TDef['entityTypes']
    ? TDef['entityTypes'][TName] extends infer E extends DefineEntityTypeInput
      ? Override<
          TopLevelBoundOpsFor<TDef, TOps, TName, TIsCollection>,
          InlineBoundOpsFor<TDef, E, TField>
        > extends infer OwnOps extends Record<string, OperationModel<object, unknown>>
        ? E extends { readonly baseType: infer TBase extends string }
          ? Override<
              ResolveEntityBoundOps<
                TDef,
                ResolveTargetKey<TDef, TBase, TDef['entityTypes']>,
                TOps,
                TField,
                TIsCollection,
                TVisited | TName
              >,
              OwnOps
            >
          : OwnOps
        : Record<never, never>
      : Record<never, never>
    : Record<never, never>;

type MatchingUnboundOp<
  TDef extends SchemaDefinitionInput,
  TOps extends Readonly<Record<string, DefineOperationInput>>,
  TTargetName extends string
> = {
  [K in keyof TOps & string]: IsOpBound<TOps[K]> extends false
    ? StripQualifier<TTargetName, TDef['namespace'], GetAlias<TDef>> extends OpNameOf<K, TOps[K]>
      ? BuildOperationModel<TDef, TOps[K]>
      : never
    : never;
}[keyof TOps & string];

type ResolveUnboundOps<
  TDef extends SchemaDefinitionInput,
  TOps extends Readonly<Record<string, DefineOperationInput>>,
  TImportsField extends 'actionImports' | 'functionImports'
> = TDef extends { readonly [P in TImportsField]: infer Imports extends Readonly<Record<string, string>> }
  ? {
      readonly [K in keyof Imports & string as [
        MatchingUnboundOp<TDef, TOps, Imports[K] & string>
      ] extends [never]
        ? never
        : K]: MatchingUnboundOp<TDef, TOps, Imports[K] & string>;
    }
  : {
      readonly [K in keyof TOps & string as IsOpBound<TOps[K]> extends false
        ? OpNameOf<K, TOps[K]>
        : never]: BuildOperationModel<TDef, TOps[K]>;
    };

/** Full `ServiceModel` derived from a `defineSchema(...)` literal definition. */
export type DeriveServiceModel<TDef extends SchemaDefinitionInput> = {
  readonly entities: {
    readonly [TName in keyof TDef['entityTypes'] & string]: {
      readonly properties: ResolveEntityProperties<TDef, TName, 'output'>;
      readonly inputProperties: ResolveEntityProperties<TDef, TName, 'input'>;
      readonly filterProps: ResolveEntityFilterProps<TDef, TName>;
      readonly keys: ResolveEntityKeys<TDef, TName>;
      readonly singleKey: SingleKeyFromKeys<ResolveEntityKeys<TDef, TName>>;
      readonly navigations: ResolveEntityNavigations<TDef, TName>;
      readonly entityActions: ResolveEntityBoundOps<
        TDef,
        TName,
        GetActions<TDef>,
        'entityActions',
        false
      >;
      readonly collectionActions: ResolveEntityBoundOps<
        TDef,
        TName,
        GetActions<TDef>,
        'collectionActions',
        true
      >;
      readonly entityFunctions: ResolveEntityBoundOps<
        TDef,
        TName,
        GetFunctions<TDef>,
        'entityFunctions',
        false
      >;
      readonly collectionFunctions: ResolveEntityBoundOps<
        TDef,
        TName,
        GetFunctions<TDef>,
        'collectionFunctions',
        true
      >;
    };
  };
  readonly entitySets: {
    readonly [K in keyof GetEntitySets<TDef> & string]: GetEntitySets<TDef>[K] extends infer S extends
      DefineEntitySetInput
      ? ResolveTargetKey<TDef, S['entityType'], TDef['entityTypes']>
      : string;
  };
  readonly singletons: {
    readonly [K in keyof GetSingletons<TDef> & string]: GetSingletons<TDef>[K] extends infer S extends
      DefineSingletonInput
      ? ResolveTargetKey<TDef, S['entityType'], TDef['entityTypes']>
      : string;
  };
  readonly unboundActions: ResolveUnboundOps<TDef, GetActions<TDef>, 'actionImports'>;
  readonly unboundFunctions: ResolveUnboundOps<TDef, GetFunctions<TDef>, 'functionImports'>;
  readonly enums: {
    readonly [K in keyof GetEnums<TDef> & string]: GetEnums<TDef>[K] extends infer E extends
      DefineEnumInput
      ? E['members']
      : Record<string, number>;
  };
  readonly complexTypes: {
    readonly [K in keyof GetComplexTypes<TDef> & string]: ComplexPropertiesOf<TDef, K, 'output'>;
  };
};

// ============================================================================
// Runtime Builders
// ============================================================================

/**
 * Pairs a pre-resolved `ServiceModel` type contract (typically emitted by the CSDL compiler)
 * with a compact `RuntimeSchema` IR object. Zero runtime overhead and zero recursive TS evaluation.
 */
export function createSchema<TModel extends ServiceModel>(
  runtime: RuntimeSchema,
): TypedSchema<TModel> {
  return { runtime };
}

function stripSchemaQualifier(
  name: string,
  namespace: string,
  alias: string | undefined,
): string {
  const nsPrefix = `${namespace}.`;
  if (namespace && name.startsWith(nsPrefix)) {
    return name.slice(nsPrefix.length);
  }
  if (alias) {
    const aliasPrefix = `${alias}.`;
    if (name.startsWith(aliasPrefix)) {
      return name.slice(aliasPrefix.length);
    }
  }
  return name;
}

function normalizeTarget(
  name: string,
  namespace: string,
  alias: string | undefined,
  knownKeys: Readonly<Record<string, unknown>>,
): string {
  if (name in knownKeys) {
    return name;
  }
  const stripped = stripSchemaQualifier(name, namespace, alias);
  return stripped in knownKeys ? stripped : name;
}

function normalizeNavigations(
  navs: Readonly<Record<string, DefineNavigationInput>> | undefined,
  namespace: string,
  alias: string | undefined,
  entityTypes: Readonly<Record<string, DefineEntityTypeInput>>,
): Record<string, RuntimeNavigationDef> {
  const out: Record<string, RuntimeNavigationDef> = {};
  if (!navs) {
    return out;
  }
  for (const [navName, nav] of Object.entries(navs)) {
    out[navName] = {
      target: normalizeTarget(nav.target, namespace, alias, entityTypes),
      collection: nav.collection ?? false,
      ...(nav.nullable !== undefined ? { nullable: nav.nullable } : {}),
    };
  }
  return out;
}

function findPropertyInEntityChain(
  entityName: string,
  propName: string,
  entityTypes: Readonly<Record<string, DefineEntityTypeInput>>,
  namespace: string,
  alias: string | undefined,
): TypeRef | undefined {
  const visited = new Set<string>();
  let curr: string | undefined = entityName;
  while (curr && !visited.has(curr)) {
    visited.add(curr);
    const def: DefineEntityTypeInput | undefined = entityTypes[curr];
    if (!def) {
      break;
    }
    const prop = def.properties?.[propName];
    if (prop) {
      return prop;
    }
    curr = def.baseType
      ? normalizeTarget(def.baseType, namespace, alias, entityTypes)
      : undefined;
  }
  return undefined;
}

function ancestorHasKeys(
  entityName: string,
  entityTypes: Readonly<Record<string, DefineEntityTypeInput>>,
  namespace: string,
  alias: string | undefined,
): boolean {
  const visited = new Set<string>([entityName]);
  const own = entityTypes[entityName];
  let curr = own?.baseType
    ? normalizeTarget(own.baseType, namespace, alias, entityTypes)
    : undefined;
  while (curr && !visited.has(curr)) {
    visited.add(curr);
    const def: DefineEntityTypeInput | undefined = entityTypes[curr];
    if (!def) {
      break;
    }
    if ((def.keys && def.keys.length > 0) || def.properties?.['id']) {
      return true;
    }
    curr = def.baseType
      ? normalizeTarget(def.baseType, namespace, alias, entityTypes)
      : undefined;
  }
  return false;
}

function collectOperations(
  kind: 'action' | 'function',
  topLevelOps: Readonly<Record<string, DefineOperationInput>> | undefined,
  entityTypes: Readonly<Record<string, DefineEntityTypeInput>>,
  namespace: string,
  alias: string | undefined,
): RuntimeOperationDef[] {
  const result: RuntimeOperationDef[] = [];

  if (topLevelOps) {
    for (const [key, op] of Object.entries(topLevelOps)) {
      const isBound = op.isBound ?? Boolean(op.bindingEntityType);
      const bindingEntityType =
        isBound && op.bindingEntityType !== undefined
          ? normalizeTarget(op.bindingEntityType, namespace, alias, entityTypes)
          : undefined;
      result.push({
        kind,
        name: op.name ?? key,
        ...(op.namespace !== undefined ? { namespace: op.namespace } : {}),
        isBound,
        ...(isBound && op.bindingParameterName !== undefined
          ? { bindingParameterName: op.bindingParameterName }
          : {}),
        ...(isBound && bindingEntityType !== undefined ? { bindingEntityType } : {}),
        ...(isBound ? { bindingCollection: op.bindingCollection ?? false } : {}),
        parameters: op.parameters ?? {},
        ...(op.returnType !== undefined ? { returnType: op.returnType } : {}),
      });
    }
  }

  const singleField = kind === 'action' ? 'entityActions' : 'entityFunctions';
  const collField = kind === 'action' ? 'collectionActions' : 'collectionFunctions';

  for (const [entityName, entityDef] of Object.entries(entityTypes)) {
    const singleOps = entityDef[singleField];
    if (singleOps) {
      for (const [opName, op] of Object.entries(singleOps)) {
        result.push({
          kind,
          name: opName,
          ...(op.namespace !== undefined ? { namespace: op.namespace } : {}),
          isBound: true,
          ...(op.bindingParameterName !== undefined
            ? { bindingParameterName: op.bindingParameterName }
            : {}),
          bindingEntityType: entityName,
          bindingCollection: false,
          parameters: op.parameters ?? {},
          ...(op.returnType !== undefined ? { returnType: op.returnType } : {}),
        });
      }
    }

    const collOps = entityDef[collField];
    if (collOps) {
      for (const [opName, op] of Object.entries(collOps)) {
        result.push({
          kind,
          name: opName,
          ...(op.namespace !== undefined ? { namespace: op.namespace } : {}),
          isBound: true,
          ...(op.bindingParameterName !== undefined
            ? { bindingParameterName: op.bindingParameterName }
            : {}),
          bindingEntityType: entityName,
          bindingCollection: true,
          parameters: op.parameters ?? {},
          ...(op.returnType !== undefined ? { returnType: op.returnType } : {}),
        });
      }
    }
  }

  return result;
}

function buildDefaultImports(ops: readonly RuntimeOperationDef[]): Record<string, string> {
  const imports: Record<string, string> = {};
  for (const op of ops) {
    if (!op.isBound) {
      imports[op.name] = op.namespace ? `${op.namespace}.${op.name}` : op.name;
    }
  }
  return imports;
}

/**
 * Ergonomic handwritten schema builder that compiles down to a `RuntimeSchema` and derives
 * the exact same `ServiceModel` compile-time contract as `createSchema<TModel>(runtime)`.
 */
export function defineSchema<const TDef extends SchemaDefinitionInput>(
  def: TDef,
): TypedSchema<DeriveServiceModel<TDef>> {
  const { namespace, alias } = def;

  const enums: Record<string, RuntimeEnumDef> = {};
  if (def.enums) {
    for (const [name, enumDef] of Object.entries(def.enums)) {
      enums[name] = {
        isFlags: enumDef.isFlags ?? false,
        members: enumDef.members,
        ...(enumDef.namespace !== undefined ? { namespace: enumDef.namespace } : {}),
      };
    }
  }

  const complexTypes: Record<string, RuntimeComplexTypeDef> = {};
  if (def.complexTypes) {
    for (const [name, complexDef] of Object.entries(def.complexTypes)) {
      const normalizedNavs = complexDef.navigations
        ? normalizeNavigations(complexDef.navigations, namespace, alias, def.entityTypes)
        : undefined;
      complexTypes[name] = {
        ...(complexDef.baseType !== undefined
          ? { baseType: normalizeTarget(complexDef.baseType, namespace, alias, def.complexTypes) }
          : {}),
        properties: complexDef.properties ?? {},
        ...(normalizedNavs ? { navigations: normalizedNavs } : {}),
      };
    }
  }

  const entityTypes: Record<string, RuntimeEntityTypeDef> = {};
  for (const [name, entityDef] of Object.entries(def.entityTypes)) {
    const resolvedKeys: RuntimeKeyRef[] = [];
    if (entityDef.keys !== undefined) {
      for (const k of entityDef.keys) {
        if (typeof k === 'string') {
          const propType = findPropertyInEntityChain(
            name,
            k,
            def.entityTypes,
            namespace,
            alias,
          );
          if (!propType) {
            throw new Error(
              `EntityType "${name}" key "${k}" was not found in properties or inherited properties`,
            );
          }
          resolvedKeys.push({ name: k, type: propType });
        } else {
          resolvedKeys.push(k);
        }
      }
    } else if (!ancestorHasKeys(name, def.entityTypes, namespace, alias)) {
      const idProp = entityDef.properties?.['id'];
      if (idProp) {
        resolvedKeys.push({ name: 'id', type: idProp });
      }
    }

    entityTypes[name] = {
      ...(entityDef.baseType !== undefined
        ? { baseType: normalizeTarget(entityDef.baseType, namespace, alias, def.entityTypes) }
        : {}),
      ...(entityDef.abstract !== undefined ? { abstract: entityDef.abstract } : {}),
      keys: resolvedKeys,
      properties: entityDef.properties ?? {},
      navigations: normalizeNavigations(entityDef.navigations, namespace, alias, def.entityTypes),
    };
  }

  const entitySets: Record<string, RuntimeEntitySetDef> = {};
  if (def.entitySets) {
    for (const [setName, setDef] of Object.entries(def.entitySets)) {
      entitySets[setName] = {
        entityType: normalizeTarget(setDef.entityType, namespace, alias, def.entityTypes),
        ...(setDef.navigationBindings ? { navigationBindings: setDef.navigationBindings } : {}),
      };
    }
  }

  const singletons: Record<string, RuntimeSingletonDef> = {};
  if (def.singletons) {
    for (const [singletonName, singletonDef] of Object.entries(def.singletons)) {
      singletons[singletonName] = {
        entityType: normalizeTarget(singletonDef.entityType, namespace, alias, def.entityTypes),
        ...(singletonDef.navigationBindings
          ? { navigationBindings: singletonDef.navigationBindings }
          : {}),
      };
    }
  }

  const actions = collectOperations('action', def.actions, def.entityTypes, namespace, alias);
  const functions = collectOperations('function', def.functions, def.entityTypes, namespace, alias);

  const actionImports = def.actionImports ?? buildDefaultImports(actions);
  const functionImports = def.functionImports ?? buildDefaultImports(functions);

  const runtime: RuntimeSchema = {
    namespace,
    ...(alias !== undefined ? { alias } : {}),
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

  return createSchema<DeriveServiceModel<TDef>>(runtime);
}
