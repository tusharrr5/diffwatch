// Barrel file: the public entry point of src/lib. It only re-exports.
export { add, multiply as times } from './math';
export * from './format';
export type { FetchOptions } from './fetch-options';
