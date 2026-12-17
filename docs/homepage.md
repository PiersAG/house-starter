# The homepage

`app/page.tsx` renders `content/homepage.json`. Two parts of it are decided for each
app (app-business-core #1564).

## The order of the sections

The order follows what the app has to prove to a visitor. It is one of a vetted set,
`components/homepage/orders.ts`; `components/homepage/validate.ts` refuses any other, and
`order` in the JSON names the one chosen. The choice is made in the factory's
Requirements stage and can be changed there or on the Iterate page.

A section that needs words only the owner can supply (customer quotes, prices, questions)
is left out until it has them. Never invent a quote, a price or an answer to fill one.

## The picture in the hero

The hero shows the app itself: `screenshot` in the JSON, with its files in
`public/homepage/`. The build takes it once the app is finished:

    npm run homepage:shot

`tests/homepage/scene.ts` says what is in the picture. The phase that builds the app's
main screen replaces the template's scene with the app's own:

- `path`: the signed-in screen that shows best what the app does.
- `prepare(page)`: fills the new account with realistic example records, through the
  app's own forms. Invented people and businesses only.
- `shows`: words from those records. Each must be in the picture.
- `alt`: one plain sentence saying what the picture shows. No `template: true`.

The same test runs in `npm run test:e2e` without saving anything, so a broken scene fails
there. It refuses an error page, a sign-in page and an empty screen. Never edit the
pictures or the `screenshot` block by hand. After changing how the app looks, take the
picture again.
