// Tests for the test helpers: each checks that a helper catches the mistake
// it guards against, so a broken page can't make the real tests pass.

const {
  test, expect, openForm, fillRequired, pickFile, photoResult, submit, uploads, lastUpload,
  makeImage, holdDecoding, releaseDecoding, crc32,
} = require('./helpers');

async function pickJpeg(page, name = 'dog.jpg') {
  await pickFile(page, { name, type: 'image/jpeg', bytes: await makeImage(page, { type: 'image/jpeg' }) });
}

test('uploads() catches an upload that also carries the original photo', async ({ page }) => {
  // A regression that adds the raw file next to the converted one would
  // upload its location data; a record of set() calls alone would miss it.
  await openForm(page, {
    init: [() => {
      const set = FormData.prototype.set;
      FormData.prototype.set = function (key, value, filename) {
        set.call(this, key, value, filename);
        if (key === 'photo') this.append('photo', document.querySelector('input[name=photo]').files[0]);
      };
    }],
  });
  await pickJpeg(page);
  expect((await photoResult(page)).ok).toBe(true);
  await fillRequired(page);
  await submit(page);

  await expect(uploads(page)).rejects.toThrow('upload 1 holds 2 photos');
});

test('submit() fails when the browser blocks an invalid form', async ({ page }) => {
  // Required fields left empty: no submit happens, so a following
  // "nothing was uploaded" check must not pass on its own.
  await openForm(page);
  await expect(submit(page)).rejects.toThrow('the form did not submit');
});

test('makeImage() fails if the canvas cannot encode the type', async ({ page }) => {
  // Otherwise a "WebP" fixture could quietly be a PNG, and the WebP privacy
  // tests would pass without testing the WebP check.
  await openForm(page, {
    init: [() => {
      const toBlob = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
        return toBlob.call(this, callback, type === 'image/webp' ? 'image/png' : type, quality);
      };
    }],
  });
  await expect(makeImage(page, { type: 'image/webp' })).rejects.toThrow('cannot encode image/webp');
});

test('lastUpload() says so when no photo was uploaded', async ({ page }) => {
  await openForm(page);
  await fillRequired(page);
  await submit(page);
  await expect(lastUpload(page)).rejects.toThrow('no photo was uploaded');
});

test('lastUpload() rejects a point outside the image', async ({ page }) => {
  // Reading outside the bitmap would otherwise give a "transparent" pixel.
  await openForm(page);
  await pickJpeg(page);
  expect((await photoResult(page)).ok).toBe(true);
  await fillRequired(page);
  await submit(page);
  await expect(lastUpload(page, [[500, 10]])).rejects.toThrow('point 500,10 is outside the 400×300 upload');
});

test('holdDecoding() holds a photo until releaseDecoding(), however long that takes', async ({ page }) => {
  await openForm(page, { init: [holdDecoding] });
  await pickJpeg(page);
  await page.waitForTimeout(1500); // longer than the old fixed delays added up to
  await expect(page.locator('.photo-status')).toHaveText('Preparing your photo…');
  await expect(page.locator('.photo-preview')).toBeHidden();

  await releaseDecoding(page);
  expect((await photoResult(page)).ok).toBe(true);
});

test('photoResult() gives no preview info for a rejected photo', async ({ page }) => {
  await openForm(page);
  await pickJpeg(page);
  expect((await photoResult(page)).info).toMatch(/^dog\.webp · /);

  await pickFile(page, { name: 'dog.gif', type: 'image/gif', bytes: Buffer.from('GIF89a') });
  const result = await photoResult(page);
  expect(result.ok).toBe(false);
  expect(result.info).toBeNull();
});

test('pickFile() can make a zero-filled file of a given size in the page', async ({ page }) => {
  await openForm(page, {
    init: [() => {
      document.addEventListener('change', (event) => {
        const file = event.target.files && event.target.files[0];
        if (file) window.__picked = { name: file.name, type: file.type, size: file.size };
      }, true);
    }],
  });
  await pickFile(page, { name: 'big.jpg', type: 'image/jpeg', size: 1234 });
  expect(await page.evaluate(() => window.__picked)).toEqual({ name: 'big.jpg', type: 'image/jpeg', size: 1234 });
});

test('crc32() matches the standard CRC-32 check value', () => {
  expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
});

test.fail('an uncaught error in the page fails the test', async ({ page }) => {
  await openForm(page);
  await page.evaluate(() => setTimeout(() => { throw new Error('boom'); }));
  await page.waitForTimeout(100);
});
