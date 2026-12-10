/**
 * One «today» per operation (ARC-03@PoC FR 7, П-27): the dependencies of an operation with `today(space)` already read,
 * so every later `deps.today(...)` of the operation returns the same date — near midnight in the space's time zone two
 * reads can differ. Call it at the start of the operation, before any transaction of the calling module: the space's
 * time zone lives in module household's database, and a read there inside another module's locked transaction holds
 * that lock for a second connection's round trip (and can deadlock with it).
 */
export async function withTodayOnce<D extends { readonly today: (householdId: string) => Promise<string> }>(
  deps: D,
  householdId: string,
): Promise<D> {
  const today = await deps.today(householdId);
  return { ...deps, today: () => Promise.resolve(today) };
}

const perRequest = new WeakMap<object, WeakMap<object, Promise<unknown>>>();

/**
 * `withTodayOnce` for a module's services of one request: the first call reads `today(space)` and every later call of
 * the same request (`ctx`) and services gets the same promise, so a handler and the helpers it calls share one read.
 */
export function servicesWithTodayOnce<
  S extends { readonly deps: { readonly today: (h: string) => Promise<string> } },
>(ctx: object, services: S, householdId: string): Promise<S> {
  let byServices = perRequest.get(ctx);
  if (!byServices) perRequest.set(ctx, (byServices = new WeakMap()));
  let once = byServices.get(services) as Promise<S> | undefined;
  if (!once) {
    once = withTodayOnce(services.deps, householdId).then((deps) => ({ ...services, deps }));
    byServices.set(services, once);
  }
  return once;
}
