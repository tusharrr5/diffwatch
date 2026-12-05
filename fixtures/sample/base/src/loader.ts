// The import path is built from a variable at runtime, so no static tool can know
// exactly which file it loads. DiffWatch must report this as untraced.
export async function loadPlugin(name: string): Promise<unknown> {
  return import(`./plugins/${name}`);
}
