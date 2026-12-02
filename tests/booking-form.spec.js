// The booking form itself: validation, submitting, and what happens when the
// photo script is missing.

const { test, expect } = require('@playwright/test');
const { openForm, fillRequired, submit, uploads, PAGE_URL } = require('./helpers');

const note = '.form-note';
const THANKS = 'Thanks! This is a demo form, so nothing was sent.';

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

  await expect(page.locator(note)).toHaveText(THANKS);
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
