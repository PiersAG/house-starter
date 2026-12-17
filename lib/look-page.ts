// The page a personality setting names (app-business-core issue 1562).
//
// A setting for one page is written into app/globals.css against that page's
// ROUTE, as the app's files name it: /dashboard/clients/[id], the same for every
// client. The browser only knows the address (/dashboard/clients/42), so the
// address is turned back into the route here. An id never reaches the page's
// markup through this: the route holds the bracketed name, not the value.

type Params = Readonly<Record<string, string | string[] | undefined>> | null;

const same = (a: string, b: string) => {
  if (a === b) return true;
  try {
    return decodeURIComponent(a) === decodeURIComponent(b);
  } catch {
    return false; // a malformed escape is simply not the same text
  }
};

/** The route pattern of an address: each parameter's value replaced by its name,
 *  from the end of the address back, so a fixed word that happens to equal an id
 *  (/clients/clients) keeps its place. */
export function routeOf(pathname: string, params: Params): string {
  const segments = pathname.split("/").filter(Boolean);
  let end = segments.length;
  for (const [name, value] of Object.entries(params ?? {}).reverse()) {
    if (value === undefined) continue;
    const values = Array.isArray(value) ? value : [value];
    if (values.length === 0) continue;
    for (let at = end - values.length; at >= 0; at--) {
      if (!values.every((v, i) => same(segments[at + i], v))) continue;
      segments.splice(
        at,
        values.length,
        Array.isArray(value) ? `[...${name}]` : `[${name}]`,
      );
      end = at;
      break;
    }
  }
  return `/${segments.join("/")}`;
}
