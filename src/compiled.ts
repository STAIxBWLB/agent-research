export function compiledBuild(): boolean {
  return import.meta.dir.startsWith("/$bunfs/");
}
