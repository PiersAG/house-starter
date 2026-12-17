// The app's name as its logo (app-business-core issue 1563): set in the app's own heading
// font and its theme's colours, with the mark beside it where the app's choice asks for it.
// Every choice is in the generated lib/brand.ts. docs/wordmark.md.

import { brand } from "@/lib/brand";
import { faviconUrl, splitName } from "@/lib/brand-mark";

export function Wordmark({ name }: { name: string }) {
  const [first, rest] = brand.split ? splitName(name) : ["", name];
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      {brand.beside ? (
        // The picture the browser tab shows, so the two can never differ. It is already in
        // the page, so there is nothing for next/image to fetch or resize.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={faviconUrl(name)} alt="" width={28} height={28} className="size-7 shrink-0" />
      ) : null}
      <span className={`min-w-0 break-words text-xl ${brand.lettering} ${brand.colours[1]}`}>
        {first ? <span className={brand.colours[0]}>{first}</span> : null}
        {rest}
      </span>
    </span>
  );
}
