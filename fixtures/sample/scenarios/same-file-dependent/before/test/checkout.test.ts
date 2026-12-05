import { checkoutLine } from '../src/services/checkout';

if (!checkoutLine(10, { label: 'Total', currency: 'USD' }).startsWith('Total')) throw new Error('checkoutLine failed');
