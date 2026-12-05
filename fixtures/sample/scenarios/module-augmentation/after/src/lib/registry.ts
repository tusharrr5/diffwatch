export interface Registry {
  core: string;
  version: string;
}

export function lookup(registry: Registry): Registry {
  return registry;
}
