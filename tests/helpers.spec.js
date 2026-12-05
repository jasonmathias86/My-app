// Tests for the test helpers: each checks that a helper catches the mistake
// it guards against, so a broken page can't make the real tests pass.

const base = require('@playwright/test');
const {
  test,
  expect,
  watchPageErrors,
  openForm,
  fillRequired,
  pickFile,
  pickJpeg,
  photoResult,
  submit,
  uploads,
  lastUpload,
  makeImage,
  holdDecoding,
  releaseDecoding,
  crc32,
  blockWeather,
  PAGE_URL,
} = require('./helpers');

// Init script: makes the canvas answer a WebP request with `result` instead
// ('png' as Safari does, or 'null').
function noWebPEncoder(result) {
  const script = (result) => {
    const toBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
      if (type !== 'image/webp') return toBlob.call(this, callback, type, quality);
      if (result === 'null') return setTimeout(() => callback(null));
      return toBlob.call(this, callback, 'image/png', quality);
    };
  };
  return { content: `(${script})(${JSON.stringify(result)})` };
}

// ---------- recordUploads / uploads() / lastUpload() ----------

test('uploads() catches an upload that also carries the original photo', async ({ page }) => {
  // A regression that adds the raw file next to the converted one would
  // upload its location data; a record of set() calls alone would miss it.
  await openForm(page, {
    init: [
      () => {
        const set = FormData.prototype.set;
        FormData.prototype.set = function (key, value, filename) {
          set.call(this, key, value, filename);
          if (key === 'photo') this.append('photo', document.querySelector('input[name=photo]').files[0]);
        };
      },
    ],
  });
  await pickJpeg(page);
  expect((await photoResult(page)).ok).toBe(true);
  await fillRequired(page);
  await submit(page);

  await expect(uploads(page)).rejects.toThrow('upload 1 holds 2 photos');
  await expect(lastUpload(page)).rejects.toThrow('the upload holds 2 photos');
});

test('uploads() sees a photo put in a FormData not built from the form', async ({ page }) => {
  // A regression could build its own FormData and append the original file;
  // "nothing was uploaded" checks must not pass then.
  await openForm(page);
  await pickJpeg(page, 'original.jpg');
  await page.evaluate(() => {
    const data = new FormData();
    data.append('photo', document.querySelector('input[name=photo]').files[0]);
  });
  expect(await uploads(page)).toEqual([{ name: 'original.jpg', type: 'image/jpeg', size: expect.any(Number) }]);
});

test('lastUpload() tells "no upload was built" from "no photo was uploaded"', async ({ page }) => {
  await openForm(page);
  await expect(lastUpload(page)).rejects.toThrow('no upload was built');
  await fillRequired(page);
  await submit(page);
  await expect(lastUpload(page)).rejects.toThrow('no photo was uploaded');
});

test("lastUpload() rejects points on or outside the image's edges", async ({ page }) => {
  // A point outside the bitmap would read as a transparent pixel. The upload
  // is 400×300, so x = 400 and y = 300 are just outside it.
  await openForm(page);
  await pickJpeg(page);
  expect((await photoResult(page)).ok).toBe(true);
  await fillRequired(page);
  await submit(page);
  for (const [x, y] of [
    [400, 0],
    [0, 300],
    [-1, 0],
  ]) {
    await expect(lastUpload(page, [[x, y]])).rejects.toThrow(`point ${x},${y} is outside the 400×300 upload`);
  }
  expect((await lastUpload(page, [[399, 299]])).pixels).toHaveLength(1);
});

// ---------- submit() ----------

test('submit() fails when the browser blocks an invalid form', async ({ page }) => {
  // Required fields left empty: no submit happens, so a following
  // "nothing was uploaded" check must not pass on its own.
  await openForm(page);
  await expect(submit(page)).rejects.toThrow('the form did not submit');
});

test('submit() says it needs openForm()', async ({ page }) => {
  await page.goto(PAGE_URL);
  await expect(submit(page)).rejects.toThrow('submit() needs a page opened with openForm()');
});

// ---------- makeImage() ----------

for (const [label, result, message] of [
  ['makes a PNG instead (Safari)', 'png', 'the canvas cannot encode image/webp (it made image/png)'],
  ['makes nothing', 'null', 'the canvas cannot encode image/webp'],
]) {
  test(`makeImage() fails if the canvas ${label}`, async ({ page }) => {
    // Otherwise a "WebP" fixture could quietly be a PNG, and the WebP privacy
    // tests would pass without testing the WebP check.
    await openForm(page, { init: [noWebPEncoder(result)] });
    await expect(makeImage(page, { type: 'image/webp' })).rejects.toThrow(message);
  });
}

// ---------- holdDecoding / releaseDecoding() ----------

test('holdDecoding() holds both createImageBitmap and <img> loads until released', async ({ page }) => {
  // A fake clock, so a hold that's really just a long timer is caught below.
  await page.clock.install();
  await openForm(page, { init: [holdDecoding] });
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 4;
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    window.__done = { bitmap: false, img: false };
    createImageBitmap(blob).then(() => {
      window.__done.bitmap = true;
    });
    const img = new Image();
    img.onload = () => {
      window.__done.img = true;
    };
    img.src = URL.createObjectURL(blob);
  });
  // Proving something didn't happen needs some wait: unheld, a 4×4 image
  // decodes in a few milliseconds.
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.__done)).toEqual({ bitmap: false, img: false });
  // And it's held by the gate, not a timer: an hour of page time changes nothing.
  await page.clock.runFor(60 * 60 * 1000);
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => window.__done)).toEqual({ bitmap: false, img: false });

  await releaseDecoding(page);
  await expect.poll(() => page.evaluate(() => window.__done)).toEqual({ bitmap: true, img: true });
});

test('holdDecoding() keeps a picked photo converting until releaseDecoding()', async ({ page }) => {
  await openForm(page, { init: [holdDecoding] });
  await pickJpeg(page);
  await page.waitForTimeout(300); // as above: time it would need to convert
  await expect(page.locator('.photo-status')).toHaveText('Preparing your photo…');
  await expect(page.locator('.photo-preview')).toBeHidden();

  await releaseDecoding(page);
  expect((await photoResult(page)).ok).toBe(true);
});

test('releaseDecoding() says it needs holdDecoding', async ({ page }) => {
  await openForm(page);
  await expect(releaseDecoding(page)).rejects.toThrow('releaseDecoding() needs the holdDecoding init script');
});

// ---------- photoResult() and pickFile() ----------

test('photoResult() gives no preview info for a rejected photo', async ({ page }) => {
  // Pick a good photo first: its info line stays in the (hidden) preview, so
  // info being null must come from photoResult, not from an empty element.
  await openForm(page);
  await pickJpeg(page);
  expect((await photoResult(page)).info).toMatch(/^dog\.webp · /);

  await pickFile(page, { name: 'dog.gif', type: 'image/gif', bytes: Buffer.from('GIF89a') });
  const result = await photoResult(page);
  expect(result.ok).toBe(false);
  expect(result.info).toBeNull();
});

test("pickFile() keeps the given type, even one that doesn't match the name", async ({ page }) => {
  // setInputFiles would infer image/jpeg from ".jpg"; the specs rely on
  // generic and empty types reaching the script as given.
  await openForm(page, {
    init: [
      () => {
        window.__picked = [];
        document.addEventListener(
          'change',
          (event) => {
            const file = event.target.files && event.target.files[0];
            if (file) window.__picked.push({ name: file.name, type: file.type, size: file.size });
          },
          true
        );
      },
    ],
  });
  await pickFile(page, { name: 'zeros.jpg', type: 'application/octet-stream', size: 1234 });
  await pickFile(page, { name: 'zeros.jpg', type: '', bytes: Buffer.alloc(10) });
  expect(await page.evaluate(() => window.__picked)).toEqual([
    { name: 'zeros.jpg', type: 'application/octet-stream', size: 1234 },
    { name: 'zeros.jpg', type: '', size: 10 },
  ]);
});

// ---------- the uncaught-error check ----------

// ---------- the weather block ----------

test('the shared test blocks the weather request itself, so no test reaches Open-Meteo', async ({ page }) => {
  const failed = page.waitForEvent('requestfailed', (request) =>
    request.url().startsWith('https://api.open-meteo.com/')
  );
  await page.goto(PAGE_URL);
  // ERR_BLOCKED_BY_CLIENT is blockWeather()'s own code (Chromium adds
  // ".Inspector" for a request Playwright aborted): a real network failure
  // would give another one.
  expect((await failed).failure().errorText).toMatch(/^net::ERR_BLOCKED_BY_CLIENT\b/);
});

base.test('watchPageErrors() collects an uncaught page error, and assertNone() fails on it', async ({ page }) => {
  await blockWeather(page);
  const watch = watchPageErrors(page);
  await page.goto(PAGE_URL);
  const error = page.waitForEvent('pageerror');
  await page.evaluate(() =>
    setTimeout(() => {
      throw new Error('boom');
    })
  );
  await error;
  expect(watch.errors).toEqual(['boom']);
  expect(() => watch.assertNone()).toThrow(/boom/);
});

test.fail('the test fixture fails a test whose page threw', async ({ page }) => {
  // Everything in the body passes, so the expected failure can only come
  // from the fixture's check after the test.
  await openForm(page);
  const error = page.waitForEvent('pageerror');
  await page.evaluate(() =>
    setTimeout(() => {
      throw new Error('boom');
    })
  );
  expect((await error).message).toBe('boom');
});

test('crc32() matches the standard CRC-32 check value', () => {
  expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
});
