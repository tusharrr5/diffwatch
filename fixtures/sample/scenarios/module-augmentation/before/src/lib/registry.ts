export interface Registry {
  core: string;
}

export function lookup(registry: Registry): Registry {
  return registry;
}
