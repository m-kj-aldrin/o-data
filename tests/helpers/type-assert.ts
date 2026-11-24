/**
 * Zero-dependency compile-time type assertion utilities.
 */

export type AssertEqual<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

export type AssertNotEqual<A, B> = AssertEqual<A, B> extends true ? false : true;

export type Expect<T extends true> = T;

export type ExpectFalse<T extends false> = T;

export type IsNever<T> = [T] extends [never] ? true : false;

export type AssertExtends<Sub, Super> = [Sub] extends [Super] ? true : false;

/**
 * Compile-time value-level type witness helper with zero runtime effect.
 */
export function expectType<T>(_value: T): void {}
