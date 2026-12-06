// The changed code in the test-name-match scenario: one exported function.

/** Area of a circle. */
export function circleArea(radius: number, scale: number = 1): number {
  return Math.PI * radius * radius * scale;
}
