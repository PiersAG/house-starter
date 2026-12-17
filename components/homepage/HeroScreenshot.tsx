import type { HomepageScreenshot } from "./types";

/**
 * The picture of the real app in the hero (app-business-core issue 1564). The build
 * takes it (npm run homepage:shot) and records it in content/homepage.json; a page
 * with none on file shows the hero without a picture.
 *
 * Plain <img> inside <picture>, not next/image: the files are already the size they
 * are shown at, and a phone gets its own picture rather than a shrunken wide one.
 * Width and height are set, so the page does not jump as the picture loads.
 */
export function HeroScreenshot({
  screenshot,
}: {
  screenshot?: HomepageScreenshot;
}) {
  if (!screenshot) return null;
  return (
    <div className="mx-auto mt-10 max-w-5xl sm:mt-14">
      <picture>
        <source
          media="(max-width: 639px)"
          srcSet={screenshot.phone.src}
          width={screenshot.phone.width}
          height={screenshot.phone.height}
        />
        <img
          src={screenshot.wide.src}
          width={screenshot.wide.width}
          height={screenshot.wide.height}
          alt={screenshot.alt}
          fetchPriority="high"
          className="h-auto w-full rounded-lg border border-border bg-surface"
        />
      </picture>
    </div>
  );
}
