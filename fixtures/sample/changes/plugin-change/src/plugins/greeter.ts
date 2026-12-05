// Never imported statically: only loader.ts can reach it, through a dynamic import.
export default function greet(name: string): string {
  return `Namaste, ${name}!`;
}
