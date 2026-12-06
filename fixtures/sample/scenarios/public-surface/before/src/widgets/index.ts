// Entry point for `fixture-shop/widgets`. Import, then export: not an `export ... from`,
// like Hono's src/jsx/index.ts (`import { jsx } from './base'` ... `export { jsx }`).
import { widget } from './widget';

export const WIDGETS_VERSION = 1;
export { widget as makeWidget };
