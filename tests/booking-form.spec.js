// The booking form itself: validation, submitting, and what happens when the
// photo script is missing.

const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const { openForm, fillRequired, submit, uploads, PAGE_URL } = require('./helpers');

const note = '.form-note';
const THANKS = 'Thanks! This is a demo form, so nothing was sent.';
const NOT_SENT = "Sorry, the page didn't finish loading, so your booking wasn't sent. Please reload and try again.";

test('an empty email blocks the submit', async ({ page }) => {
  await openForm(page);
  await page.fill('input[name=name]', 'Sam');
  await page.click('button[type=submit]');

  const email = page.locator('input[name=email]');
  expect(await email.evaluate((el) => el.validity.valueMissing)).toBe(true);
  await expect(page.locator(note)).toBeHidden();
  expect(await uploads(page)).toEqual([]);
});

test('a malformed email blocks the submit', async ({ page }) => {
  await openForm(page);
  await page.fill('input[name=name]', 'Sam');
  await page.fill('input[name=email]', 'not-an-email');
  await page.click('button[type=submit]');

  expect(await page.locator('input[name=email]').evaluate((el) => el.validity.typeMismatch)).toBe(true);
  await expect(page.locator(note)).toBeHidden();
});

test('an empty name blocks the submit', async ({ page }) => {
  await openForm(page);
  await page.fill('input[name=email]', 'sam@example.com');
  await page.click('button[type=submit]');

  expect(await page.locator('input[name=name]').evaluate((el) => el.validity.valueMissing)).toBe(true);
  await expect(page.locator(note)).toBeHidden();
});

test('a valid submit shows the thanks note and stays on the page', async ({ page }) => {
  const errors = await openForm(page);
  await fillRequired(page);
  await submit(page);

  await expect(page.locator(note)).toBeVisible();
  expect(page.url()).toBe(PAGE_URL);
  expect(await uploads(page)).toEqual([null]); // no photo picked
  expect(errors).toEqual([]);
});

test('the thanks note hides again when the form is edited', async ({ page }) => {
  await openForm(page);
  await fillRequired(page);
  await submit(page);
  await expect(page.locator(note)).toBeVisible();

  await page.locator('textarea[name=message]').pressSequentially('x');
  await expect(page.locator(note)).toBeHidden();
});

test('without the photo script, submit still responds and keeps details out of the URL', async ({ page }) => {
  await page.route('**/photo-upload.js', (route) => route.abort());
  await page.goto(PAGE_URL);
  await fillRequired(page);
  await page.click('button[type=submit]');

  await expect(page.locator('.form-error')).toHaveText(NOT_SENT);
  expect(page.url()).toBe(PAGE_URL); // no ?name=…&email=…
});

test('the thanks note and error message stay in the page for screen readers', async ({ page }) => {
  // Live regions are announced when their text changes. One that is hidden
  // (display:none or [hidden]) until it has a message may not be announced.
  await openForm(page);
  for (const selector of [note, '.form-error']) {
    const region = page.locator(selector);
    await expect(region).toHaveText('');
    expect(await region.evaluate((el) => el.hidden || getComputedStyle(el).display === 'none')).toBe(false);
  }

  await fillRequired(page);
  await submit(page);
  await expect(page.locator(note)).toHaveText(THANKS);

  await page.locator('textarea[name=message]').pressSequentially('x');
  await expect(page.locator(note)).toHaveText('');
});

test('the script marks the form ready once it handles submits', async ({ page }) => {
  await openForm(page);
  await expect(page.locator('form.booking-form')).toHaveAttribute('data-ready', 'true');
});

test('without the photo script, the customer is told the booking was not sent', async ({ page }) => {
  // Once sendBooking is connected, the thanks note will say the booking went
  // through, so the fallback must not reuse it.
  await page.route('**/photo-upload.js', (route) => route.abort());
  await page.goto(PAGE_URL);
  await fillRequired(page);
  await page.click('button[type=submit]');

  await expect(page.locator('.form-error')).toHaveText(NOT_SENT);
  await expect(page.locator(note)).toHaveText('');
});

test.describe('with JavaScript off', () => {
  test.use({ javaScriptEnabled: false });

  test('a native submit does not upload the photo file', async ({ page }) => {
    // Served from a made-up http origin so the native POST can be caught.
    // Without JavaScript nothing re-encodes the photo, so its bytes (and any
    // EXIF/GPS in them) must not be sent.
    const root = path.join(__dirname, '..');
    let posted = null;
    await page.route('http://pawsome.test/**', async (route) => {
      const request = route.request();
      if (request.method() === 'POST') {
        posted = { type: request.headers()['content-type'], body: request.postDataBuffer() };
        return route.fulfill({ body: 'ok', contentType: 'text/plain' });
      }
      const file = path.join(root, new URL(request.url()).pathname);
      return fs.existsSync(file) ? route.fulfill({ path: file }) : route.abort();
    });
    await page.goto('http://pawsome.test/index.html');
    await fillRequired(page);
    await page.setInputFiles('input[name=photo]', {
      name: 'dog.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from('JPEG-BYTES-WITH-GPS-12.3456N'),
    });
    await page.click('button[type=submit]');

    await expect.poll(() => posted).not.toBeNull();
    expect(posted.type).not.toContain('multipart');
    expect(posted.body.toString()).not.toContain('GPS-12.3456N');
  });
});

test('name and email declare their purpose for autofill', async ({ page }) => {
  await openForm(page);
  await expect(page.locator('input[name=name]')).toHaveAttribute('autocomplete', 'name');
  await expect(page.locator('input[name=email]')).toHaveAttribute('autocomplete', 'email');
});

test('the message guidance stays visible as help text, not just a placeholder', async ({ page }) => {
  await openForm(page);
  const message = page.locator('textarea[name=message]');
  await message.fill('Lab, 3 years old');
  await expect(message).toHaveAccessibleDescription(/days and times you need walks/);
  await expect(page.locator('#message-help')).toBeVisible();
});

test('optional fields say so and required ones do not', async ({ page }) => {
  await openForm(page);
  const fields = await page.$$eval('.booking-form input, .booking-form textarea', (controls) =>
    controls.map((el) => ({ name: el.name, required: el.required, label: el.closest('label').textContent })));
  expect(fields.length).toBeGreaterThan(0);
  for (const field of fields) {
    expect(`${field.name}: ${field.label.includes('(optional)')}`).toBe(`${field.name}: ${!field.required}`);
  }
});

test('the photo picker offers every extension the script accepts', async ({ page }) => {
  // Some pickers filter on accept; a file with no MIME type is only matched
  // by its extension.
  await openForm(page);
  const accept = (await page.locator('input[name=photo]').getAttribute('accept')).split(',');
  for (const type of ['image/jpeg', 'image/png', 'image/webp', '.jpg', '.jpeg', '.png', '.webp']) {
    expect(accept).toContain(type);
  }
});
