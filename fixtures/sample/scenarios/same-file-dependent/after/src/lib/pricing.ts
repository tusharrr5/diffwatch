// Same-file dependents: DisplayOptions extends PriceOptions; finalPrice reaches roundPrice
// through the private helper withTax. Other files import only DisplayOptions and finalPrice.
export interface PriceOptions {
  currencyCode: string;
  decimals?: number;
}

export interface DisplayOptions extends PriceOptions {
  label: string;
}

function withTax(amount: number, taxRate: number): number {
  return roundPrice(amount * (1 + taxRate));
}

export function roundPrice(amount: number): number {
  return Math.round(amount * 10) / 10;
}

export function finalPrice(amount: number, taxRate: number): number {
  return withTax(amount, taxRate);
}

export function freeShippingLabel(): string {
  return 'Free shipping';
}
