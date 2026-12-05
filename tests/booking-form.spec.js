// The booking form itself: validation, submitting, and what happens when the
// photo script is missing.

const fs = require('fs');
const path = require('path');
const base = require('@playwright/test');
const {
  test,
  expect,
  openForm,
  fillRequired,
  submit,
  uploads,
  pickFile,
  photoResult,
  makeImage,
  blockWeather,
  PAGE_URL,
} = require('./helpers');

const note = '.form-note';
const formError = '.form-error';
const THANKS = 'Thanks! This is a demo form, so nothing was sent.';
const NOT_SENT = "Sorry, the page didn't finish loading, so your booking wasn't sent. Please reload and try again.";

// The browser blocked the submit: no submit event and nothing built to send.
// (The note alone can't show this: it's empty until a send finishes.)
async function expectNoSubmit(page) {
  expect(await page.evaluate(() => window.__submits)).toBe(0);
  expect(await uploads(page)).toEqual([]);
  await expect(page.locator(note)).toHaveText('');
}

test('an empty email blocks the submit', async ({ page }) => {
  await openForm(page);
  await page.fill('input[name=name]', 'Sam');
  await page.click('button[type=submit]');

  const email = page.locator('input[name=email]');
  expect(await email.evaluate((el) => el.validity.valueMissing)).toBe(true);
  await expectNoSubmit(page);
});

test('a malformed email blocks the submit', async ({ page }) => {
  await openForm(page);
  await page.fill('input[name=name]', 'Sam');
  await page.fill('input[name=email]', 'not-an-email');
  await page.click('button[type=submit]');

  expect(await page.locator('input[name=email]').evaluate((el) => el.validity.typeMismatch)).toBe(true);
  await expectNoSubmit(page);
});

test('an empty name blocks the submit', async ({ page }) => {
  await openForm(page);
  await page.fill('input[name=email]', 'sam@example.com');
  await page.click('button[type=submit]');

  expect(await page.locator('input[name=name]').evaluate((el) => el.validity.valueMissing)).toBe(true);
  await expectNoSubmit(page);
});

test('a valid submit shows the thanks note and stays on the page', async ({ page }) => {
  await openForm(page);
  await fillRequired(page);
  await submit(page);

  await expect(page.locator(note)).toBeVisible();
  expect(page.url()).toBe(PAGE_URL);
  expect(await uploads(page)).toEqual([null]); // no photo picked
});

// Puts text in both message areas, as after a send (the error can't be
// produced for real while sendBooking always succeeds).
async function showMessages(page) {
  await page.evaluate(() => {
    document.querySelector('.form-note').textContent = 'Thanks!';
    document.querySelector('.form-error').textContent = "We couldn't send your booking.";
  });
}

async function expectMessagesCleared(page) {
  await expect(page.locator(note)).toHaveText('');
  await expect(page.locator(formError)).toHaveText('');
}

test('the thanks note hides again when the form is edited', async ({ page }) => {
  await openForm(page);
  await fillRequired(page);
  await submit(page);
  await expect(page.locator(note)).toHaveText(THANKS);

  await page.locator('textarea[name=message]').pressSequentially('x');
  await expect(page.locator(note)).toHaveText('');
});

test('editing the form clears a send error too', async ({ page }) => {
  await openForm(page);
  await showMessages(page);
  await page.locator('textarea[name=message]').pressSequentially('x');
  await expectMessagesCleared(page);
});

test('picking a photo clears the messages', async ({ page }) => {
  await openForm(page);
  await showMessages(page);
  await pickFile(page, { name: 'dog.jpg', type: 'image/jpeg', bytes: await makeImage(page, { type: 'image/jpeg' }) });
  await expectMessagesCleared(page);
});

test('removing the photo clears the messages', async ({ page }) => {
  await openForm(page);
  await pickFile(page, { name: 'dog.jpg', type: 'image/jpeg', bytes: await makeImage(page, { type: 'image/jpeg' }) });
  expect((await photoResult(page)).ok).toBe(true);
  await showMessages(page);
  await page.click('.photo-remove');
  await expectMessagesCleared(page);
});

test('a new submit clears an earlier send error', async ({ page }) => {
  await openForm(page);
  await fillRequired(page);
  // Leave the field first: its change event would clear the messages itself.
  await page.locator('input[name=email]').blur();
  await showMessages(page);
  await submit(page);
  await expect(page.locator(formError)).toHaveText('');
  await expect(page.locator(note)).toHaveText(THANKS);
});

test('the live regions stay in the page for screen readers, empty or not', async ({ page }) => {
  // Live regions are announced when their text changes. One that's hidden
  // (itself or by an ancestor) or has no role may not be announced.
  await openForm(page);
  const inPage = (el) => el.checkVisibility({ visibilityProperty: true }) && !el.closest('[aria-hidden="true"]');
  for (const [selector, role] of [
    [note, 'status'],
    [formError, 'alert'],
    ['.photo-status', 'status'],
  ]) {
    const region = page.locator(selector);
    await expect(region).toHaveAttribute('role', role);
    await expect(region).toHaveText('');
    expect(await region.evaluate(inPage), `${selector} while empty`).toBe(true);
    await region.evaluate((el) => {
      el.textContent = 'A message';
    });
    expect(await region.evaluate(inPage), `${selector} with a message`).toBe(true);
    await region.evaluate((el) => {
      el.textContent = '';
    });
    expect(await region.evaluate(inPage), `${selector} cleared again`).toBe(true);
  }
});

test('the script marks the form ready once it handles submits', async ({ page }) => {
  await openForm(page);
  await expect(page.locator('form.booking-form')).toHaveAttribute('data-ready', 'true');
});

test("without the photo script, submit is cancelled and says the booking wasn't sent", async ({ page }) => {
  // The inline onsubmit must cancel the native submit, which would otherwise
  // reload the page (or, as a GET, put the details in the URL). A listener on
  // window runs after it, so it sees whether the submit was cancelled.
  await page.addInitScript(() => {
    window.addEventListener('submit', (event) => {
      window.__cancelled = event.defaultPrevented;
    });
  });
  await page.route('**/photo-upload.js', (route) => route.abort());
  await page.goto(PAGE_URL);
  await expect(page.locator('form.booking-form')).toHaveAttribute('method', 'post');
  await fillRequired(page);
  await page.click('button[type=submit]');

  expect(await page.evaluate(() => window.__cancelled)).toBe(true);
  expect(page.url()).toBe(PAGE_URL); // no ?name=…&email=…
  // Once sendBooking is connected, the thanks note will say the booking went
  // through, so the fallback must not reuse it.
  await expect(page.locator(formError)).toHaveText(NOT_SENT);
  await expect(page.locator(note)).toHaveText('');
});

base.test('if the script fails partway, data-ready stays unset and the fallback answers', async ({ page }) => {
  // form.dataset.ready = 'true' must be the script's last line: set earlier,
  // a later error would leave a form that neither script nor fallback answers.
  // (Uses Playwright's own test: this one expects a page error.)
  await blockWeather(page);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const add = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (...args) {
      if (this instanceof Element && this.classList.contains('photo-remove')) throw new Error('script failed partway');
      return add.apply(this, args);
    };
  });
  await page.goto(PAGE_URL);
  expect(errors).toEqual(['script failed partway']);
  await base.expect(page.locator('form.booking-form')).not.toHaveAttribute('data-ready');

  await fillRequired(page);
  await page.click('button[type=submit]');
  await base.expect(page.locator(formError)).toHaveText(NOT_SENT);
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
    controls.map((el) => {
      const label = el.closest('label');
      return { name: el.name, required: el.required, label: label ? label.textContent : null };
    })
  );
  expect(fields.length).toBeGreaterThan(0);
  for (const field of fields) {
    expect(field.label, `${field.name} has a label`).not.toBeNull();
    expect(field.label.includes('(optional)'), `${field.name} says "(optional)"`).toBe(!field.required);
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
