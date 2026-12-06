// Uses circleArea, so tests of this file reach the change at distance 2.
import { circleArea } from './circle';

export function describeCircle(radius: number): string {
  return `area ${circleArea(radius).toFixed(2)}`;
}
