import { HeroScreenshot } from "./HeroScreenshot";
import type { HomepageHero, HomepageScreenshot } from "./types";

/**
 * Hero section — the top band of the homepage slot. Renders the product's
 * headline, sub-headline, and primary call-to-action from content/homepage.json.
 * The heading is the page's single <h1>. The picture of the real app sits under it.
 */
export function Hero({
  hero,
  screenshot,
}: {
  hero: HomepageHero;
  screenshot?: HomepageScreenshot;
}) {
  return (
    <section className="part-hero mx-auto max-w-5xl px-4 py-16 text-center sm:px-6 sm:py-24">
      <div className="mx-auto max-w-3xl">
        <h1 className="text-3xl font-semibold tracking-tight text-text-primary sm:text-4xl">
          {hero.heading}
        </h1>
        <p className="mx-auto mt-4 max-w-2xl text-lg text-text-secondary">
          {hero.subheading}
        </p>
        <div className="mt-8">
          <a
            href={hero.cta.href}
            className="inline-flex min-h-11 items-center justify-center rounded bg-primary px-6 py-2 font-medium text-primary-foreground"
          >
            {hero.cta.label}
          </a>
        </div>
      </div>
      <HeroScreenshot screenshot={screenshot} />
    </section>
  );
}
