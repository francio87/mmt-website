import { test, expect } from '@playwright/test';

const viewports = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1440, height: 900 }
];

for (const viewport of viewports) {
  test(`custom 404 ${viewport.name} has no overflow and returns 404`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const response = await page.goto('/pagina-inesistente/');
    expect(response.status()).toBe(404);
    await expect(page.getByRole('heading', { name: 'Questa pagina non si trova.' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Torna alla home', exact: true })).toHaveAttribute('href', '/it/');
    await expect(page.getByRole('link', { name: 'English home' })).toHaveAttribute('href', '/en/');
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, follow');
    await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  });
}

for (const viewport of viewports) {
  test(`home ${viewport.name} has no horizontal overflow`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/it/');
    await expect(page.locator('main .hero h1')).toHaveCount(1);
    await expect(page.locator('.hero-content')).toBeVisible();
    await expect(page.locator('#luogo-title')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    if (viewport.name === 'mobile') {
      await page.getByRole('button', { name: 'Apri menu di navigazione' }).click();
      await expect(page.locator('[data-nav]')).toHaveClass(/is-open/);
    }
  });
}

test('English page is translated in static HTML and the lightbox works with keyboard', async ({ page }) => {
  await page.goto('/en/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('heading', { name: 'San Lazzaro Gorge: the Metauro canyon near Fossombrone' })).toBeVisible();
  await page.locator('[data-lightbox-index="0"]').click();
  const dialog = page.locator('[data-gallery-dialog]');
  await expect(dialog).toHaveAttribute('open', '');
  await dialog.click({ position: { x: 4, y: 4 } });
  await expect(dialog).not.toHaveAttribute('open', '');
  await page.locator('[data-lightbox-index="0"]').click();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toHaveAttribute('open', '');
});

const consentKey = 'mmt-cookie-consent';
const consentVersion = '2026-12-21';
const googleHosts = /^https:\/\/(www\.googletagmanager\.com|([^/]+\.)?google-analytics\.com)\//;
const cloudflareHosts = /^https:\/\/(static\.)?cloudflareinsights\.com\//;

// Answers every analytics request locally and records it, so tests never send real data.
async function stubAnalytics(page) {
  const requests = { google: [], cloudflare: [] };
  await page.route(googleHosts, (route) => {
    requests.google.push(route.request().url());
    return route.fulfill({ contentType: 'text/javascript', body: '' });
  });
  await page.route(cloudflareHosts, (route) => {
    requests.cloudflare.push(route.request().url());
    return route.fulfill({ contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: '' });
  });
  return requests;
}

const storedConsent = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), consentKey);
const gaCookies = async (page) => (await page.context().cookies()).filter(({ name }) => name.startsWith('_ga'));
const banner = (page) => page.locator('[data-cookie-banner]');

async function addGaCookies(page) {
  await page.context().addCookies(['_ga', '_ga_J2K8PKY3C2'].map((name) => ({ name, value: 'test', domain: '127.0.0.1', path: '/' })));
}

for (const [name, lang] of [['Chiudi', 'it'], ['Rifiuta', 'it'], ['Close', 'en'], ['Reject', 'en']]) {
  test(`nothing third-party loads before a choice or after ${name}`, async ({ page }) => {
    const requests = await stubAnalytics(page);
    const thirdParty = [];
    page.on('request', (request) => { if (!request.url().startsWith('http://127.0.0.1:4321/') && !request.url().startsWith('data:')) thirdParty.push(request.url()); });
    await page.goto(`/${lang}/`, { waitUntil: 'networkidle' });
    await expect(banner(page)).toBeVisible();
    expect(await storedConsent(page)).toBeNull();
    for (const checkbox of await banner(page).locator('input').all()) await expect(checkbox).not.toBeChecked();

    await banner(page).getByRole('button', { name }).click();
    await expect(banner(page)).toBeHidden();
    expect(await storedConsent(page)).toMatchObject({ google: false, cloudflare: false, version: consentVersion, updatedAt: expect.any(String) });
    await page.reload({ waitUntil: 'networkidle' });
    await expect(banner(page)).toBeHidden();
    expect(requests).toEqual({ google: [], cloudflare: [] });
    expect(thirdParty).toEqual([]);
    expect(await page.evaluate(() => Boolean(window.gtag))).toBe(false);
  });
}

test('Accept loads both analytics providers, also on the next visit', async ({ page }) => {
  const requests = await stubAnalytics(page);
  await page.goto('/it/');
  await banner(page).getByRole('button', { name: 'Accetta' }).click();
  await expect.poll(() => requests).toEqual({
    google: ['https://www.googletagmanager.com/gtag/js?id=G-J2K8PKY3C2'],
    cloudflare: ['https://static.cloudflareinsights.com/beacon.min.js']
  });
  // Without this attribute the beacon loads but never reports.
  await expect(page.locator('script[src*="cloudflareinsights"]')).toHaveAttribute('data-cf-beacon', '{"token":"5b670300b7c94375a32d8aa2445dae41"}');
  expect(await storedConsent(page)).toMatchObject({ google: true, cloudflare: true });
  await page.reload();
  await expect.poll(() => [requests.google.length, requests.cloudflare.length]).toEqual([2, 2]);
  await expect(banner(page)).toBeHidden();
});

for (const [label, chosen, other] of [['Google Analytics', 'google', 'cloudflare'], ['Cloudflare Web Analytics', 'cloudflare', 'google']]) {
  test(`saving only ${label} loads only that provider`, async ({ page }) => {
    const requests = await stubAnalytics(page);
    await page.goto('/it/');
    await banner(page).getByText('Personalizza').click();
    await banner(page).getByLabel(label).check();
    await banner(page).getByRole('button', { name: 'Salva scelte' }).click();
    await expect.poll(() => requests[chosen].length).toBe(1);
    await page.reload({ waitUntil: 'networkidle' });
    expect(requests[chosen]).toHaveLength(2);
    expect(requests[other]).toEqual([]);
    expect(await storedConsent(page)).toMatchObject({ [chosen]: true, [other]: false });
  });
}

test('custom interaction events require Google Analytics consent', async ({ page }) => {
  await stubAnalytics(page);
  const setConsent = (google) => page.evaluate(([key, version, google]) => localStorage.setItem(key, JSON.stringify({ google, cloudflare: true, updatedAt: new Date().toISOString(), version })), [consentKey, consentVersion, google]);
  await page.goto('/it/');
  await setConsent(false);
  await page.reload();
  await page.locator('[data-analytics-event="gallery_open"]').first().click();
  expect(await page.evaluate(() => Boolean(window.gtag))).toBe(false);
  expect(await page.evaluate(() => Boolean(window.dataLayer))).toBe(false);

  await setConsent(true);
  await page.reload();
  await page.locator('[data-analytics-event="gallery_open"]').first().click();
  await expect.poll(() => page.evaluate(() => window.dataLayer.some((entry) => {
    const [command, eventName, parameters] = Array.from(entry);
    return command === 'event' && eventName === 'gallery_open' && parameters?.language === 'it' && parameters?.gallery_item === 1;
  }))).toBe(true);
});

test('reopening preferences changes nothing until a choice, then revoking removes Analytics', async ({ page }) => {
  const requests = await stubAnalytics(page);
  await page.goto('/it/');
  await banner(page).getByRole('button', { name: 'Accetta' }).click();
  await expect.poll(() => [requests.google.length, requests.cloudflare.length]).toEqual([1, 1]);
  await addGaCookies(page);
  const accepted = await storedConsent(page);

  const footerButton = page.locator('footer').getByRole('button', { name: 'Preferenze cookie' });
  await footerButton.press('Enter');
  await expect(banner(page)).toBeFocused();
  await expect(banner(page).getByLabel('Google Analytics')).toBeChecked();
  await expect(banner(page).getByLabel('Cloudflare Web Analytics')).toBeChecked();
  await banner(page).getByRole('button', { name: 'Chiudi' }).click();
  await expect(banner(page)).toBeHidden();
  await expect(footerButton).toBeFocused();
  expect(await storedConsent(page)).toEqual(accepted);
  expect(await gaCookies(page)).toHaveLength(2);

  await footerButton.click();
  requests.google.length = 0;
  requests.cloudflare.length = 0;
  const reloaded = page.waitForEvent('load');
  await banner(page).getByRole('button', { name: 'Rifiuta' }).click();
  await reloaded;
  await page.waitForLoadState('networkidle');
  expect(await gaCookies(page)).toEqual([]);
  expect(requests).toEqual({ google: [], cloudflare: [] });
  expect(await page.evaluate(() => Boolean(window.gtag))).toBe(false);
  expect(await storedConsent(page)).toMatchObject({ google: false, cloudflare: false });
});

test('turning off only Cloudflare reloads with only Google Analytics', async ({ page }) => {
  const requests = await stubAnalytics(page);
  await page.goto('/en/');
  await banner(page).getByRole('button', { name: 'Accept' }).click();
  await expect.poll(() => [requests.google.length, requests.cloudflare.length]).toEqual([1, 1]);
  await addGaCookies(page);
  await page.locator('footer').getByRole('button', { name: 'Cookie preferences' }).click();
  await banner(page).getByLabel('Cloudflare Web Analytics').uncheck();
  const reloaded = page.waitForEvent('load');
  await banner(page).getByRole('button', { name: 'Save choices' }).click();
  await reloaded;
  await page.waitForLoadState('networkidle');
  expect([requests.google.length, requests.cloudflare.length]).toEqual([2, 1]);
  expect(await gaCookies(page)).toHaveLength(2);
});

for (const [name, record] of [
  ['old-version', JSON.stringify({ value: 'accepted', updatedAt: '2026-07-12T00:00:00.000Z', version: '2026-07-12' })],
  ['malformed', JSON.stringify({ google: 'yes', cloudflare: true, version: consentVersion })],
  ['non-JSON', 'accepted']
]) {
  test(`${name} consent record asks again and loads nothing`, async ({ page }) => {
    const requests = await stubAnalytics(page);
    await addGaCookies(page);
    await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [consentKey, record]);
    await page.goto('/it/', { waitUntil: 'networkidle' });
    await expect(banner(page)).toBeVisible();
    expect(requests).toEqual({ google: [], cloudflare: [] });
    expect(await gaCookies(page)).toEqual([]);
  });
}

test('expanded cookie banner fits a mobile screen without covering it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/it/');
  await banner(page).getByRole('button', { name: 'Chiudi' }).click();
  await page.locator('footer').getByRole('button', { name: 'Preferenze cookie' }).click();
  await expect(banner(page).getByRole('button', { name: 'Salva scelte' })).toBeInViewport({ ratio: 1 });
  const { x, width, height } = await banner(page).boundingBox();
  expect(x).toBeGreaterThanOrEqual(0);
  expect(x + width).toBeLessThanOrEqual(390);
  expect(height).toBeLessThanOrEqual(844 * 0.8);
});

for (const [lang, label] of [['it', 'Divieto permanente di balneazione'], ['en', 'Permanent ban on swimming']]) {
  test(`${lang} visit section links the swimming ban to the municipality`, async ({ page }) => {
    await page.goto(`/${lang}/`);
    await expect(page.locator('#visita').getByRole('link', { name: label })).toHaveAttribute('href', /^https:\/\/www\.comune\.fossombrone\.ps\.it\//);
  });
}

test('map credits OpenStreetMap and has a visible Google Maps button', async ({ page }) => {
  await page.goto('/it/');
  await expect(page.locator('#mappa figcaption')).toContainText('© OpenStreetMap contributors, dati con licenza ODbL');
  const button = page.locator('#mappa').getByRole('link', { name: 'Apri in Google Maps', exact: true });
  await expect(button).toHaveAttribute('href', /^https:\/\/www\.google\.com\/maps\//);
  await expect(page.locator('#mappa figure a')).toHaveAttribute('href', await button.getAttribute('href'));
  const map = page.locator('#mappa img');
  await map.scrollIntoViewIfNeeded();
  await expect.poll(() => map.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
});

for (const viewport of [{ width: 844, height: 390 }, { width: 640, height: 360 }]) {
  test(`every menu entry can be reached at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/it/');
    await banner(page).getByRole('button', { name: 'Chiudi' }).click();
    await page.getByRole('button', { name: 'Apri menu di navigazione' }).click();
    const lastEntry = page.locator('[data-nav] a').last();
    await lastEntry.scrollIntoViewIfNeeded();
    await expect(lastEntry).toBeInViewport({ ratio: 1 });
  });
}

for (const width of [390, 900, 1440]) {
  test(`intro caption is inside its figure at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/it/');
    const figure = await page.locator('.intro-figure').boundingBox();
    const caption = await page.locator('.intro-figure figcaption').boundingBox();
    expect(caption.y + caption.height).toBeLessThanOrEqual(figure.y + figure.height + 1);
  });
}

test('first-visit cookie banner is compact, reached first and never hides the focus', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/it/');
  expect((await banner(page).boundingBox()).height).toBeLessThanOrEqual(844 * 0.33);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(banner(page).getByRole('button', { name: 'Chiudi' })).toBeFocused();

  const lastFooterLink = page.locator('footer button');
  await lastFooterLink.focus();
  // The page scrolls smoothly, so wait for it to settle.
  await expect.poll(async () => {
    const link = await lastFooterLink.boundingBox();
    return link.y + link.height <= (await banner(page).boundingBox()).y;
  }).toBe(true);

  await banner(page).getByRole('button', { name: 'Rifiuta' }).click();
  await expect(page.locator('#main')).toBeFocused();
});

test('gallery arrows and keyboard move between photos and wrap around', async ({ page }) => {
  await page.goto('/it/');
  await banner(page).getByRole('button', { name: 'Chiudi' }).click();
  const total = await page.locator('[data-lightbox-index]').count();
  await page.locator('[data-lightbox-index="0"]').click();
  const caption = page.locator('[data-gallery-caption]');
  const first = await caption.textContent();
  await page.getByRole('button', { name: 'Immagine successiva' }).click();
  await expect(caption).not.toHaveText(first);
  for (let i = 1; i < total; i += 1) await page.keyboard.press('ArrowRight');
  await expect(caption).toHaveText(first);
  await page.getByRole('button', { name: 'Immagine precedente' }).click();
  await expect(caption).not.toHaveText(first);
});

test('answers open on demand', async ({ page }) => {
  await page.goto('/it/');
  const item = page.locator('.faq-item').first();
  await expect(item.locator('p')).toBeHidden();
  await item.locator('summary').press('Enter');
  await expect(item.locator('p')).toBeVisible();
});

test('reduced motion shows every section without scrolling', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/it/');
  await expect(page.locator('html')).toHaveClass(/js/);
  await expect(page.locator('.reveal').last()).toHaveCSS('opacity', '1');
});

test('titles, answers and footer share the same left edge on desktop', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/it/');
  const lefts = await page.locator('#faq-title, .faq-item, #visita-title, #mappa-title, .site-footer p').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)));
  expect(new Set(lefts).size).toBe(1);
});
