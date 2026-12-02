// The dog photo field: in-browser WebP conversion, validation, and what the
// form uploads.

const {
  test, expect, openForm, fillRequired, pickFile, photoResult, submit, uploads, lastUpload,
  makeImage, bigPng, withExifOrientation, addWebPChunk, holdDecoding, releaseDecoding,
} = require('./helpers');

const status = '.photo-status';

// ---------- conversion ----------

test.describe('conversion', () => {
  test('a large JPEG is resized to 1600px and uploaded as WebP', async ({ page }) => {
    await openForm(page);
    const jpeg = await makeImage(page, { type: 'image/jpeg', width: 3200, height: 2400 });
    await pickFile(page, { name: 'Biscuit at the park.jpg', type: 'image/jpeg', bytes: jpeg });
    const result = await photoResult(page);
    expect(result.ok).toBe(true);
    expect(result.info).toMatch(/^Biscuit-at-the-park\.webp · /);

    await fillRequired(page);
    await submit(page);
    expect(await uploads(page)).toEqual([{ name: 'Biscuit-at-the-park.webp', type: 'image/webp', size: expect.any(Number) }]);
    const upload = await lastUpload(page);
    expect([upload.width, upload.height]).toEqual([1600, 1200]);
  });

  test('EXIF rotation is applied and the EXIF data (with GPS) is removed', async ({ page }) => {
    await openForm(page);
    const jpeg = withExifOrientation(await makeImage(page, { type: 'image/jpeg', width: 400, height: 300 }), 6);
    expect(jpeg.includes('GPS')).toBe(true);
    await pickFile(page, { name: 'rotated.jpg', type: 'image/jpeg', bytes: jpeg });
    expect((await photoResult(page)).ok).toBe(true);

    await fillRequired(page);
    await submit(page);
    const upload = await lastUpload(page);
    expect([upload.width, upload.height]).toEqual([300, 400]); // turned to portrait
    expect(upload.bytes.includes('Exif')).toBe(false);
    expect(upload.bytes.includes('GPS')).toBe(false);
  });

  test('transparency is kept in WebP', async ({ page }) => {
    await openForm(page);
    const png = await makeImage(page, { type: 'image/png', transparent: true });
    await pickFile(page, { name: 'clear.png', type: 'image/png', bytes: png });
    await photoResult(page);
    await fillRequired(page);
    await submit(page);

    const upload = await lastUpload(page, [[2, 2], [200, 150]]);
    expect(upload.pixels[0][3]).toBe(0);   // corner: transparent
    expect(upload.pixels[1][3]).toBe(255); // centre: the red square
  });

  test('without a WebP encoder (Safari), it falls back to JPEG on white', async ({ page }) => {
    await openForm(page, {
      init: [() => {
        const toBlob = HTMLCanvasElement.prototype.toBlob;
        HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
          return toBlob.call(this, callback, type === 'image/webp' ? 'image/png' : type, quality);
        };
      }],
    });
    const png = await makeImage(page, { type: 'image/png', transparent: true });
    await pickFile(page, { name: 'clear.png', type: 'image/png', bytes: png });
    await photoResult(page);
    await fillRequired(page);
    await submit(page);

    expect((await uploads(page))[0]).toMatchObject({ name: 'clear.jpg', type: 'image/jpeg' });
    const upload = await lastUpload(page, [[2, 2], [200, 150]]);
    expect(upload.pixels[0].slice(0, 3).every((v) => v > 245)).toBe(true); // corner: white
    expect(upload.pixels[1][0]).toBeGreaterThan(180);                      // centre: still red
    expect(upload.pixels[1][1]).toBeLessThan(90);
  });
});

// ---------- keeping small WebPs as they are ----------

test.describe('small WebPs that re-encoding would make bigger', () => {
  // A very low-quality WebP: re-encoding at quality 0.82 makes it bigger.
  const tinyWebP = (page) => makeImage(page, { type: 'image/webp', quality: 0.05 });

  async function uploadOf(page, bytes) {
    await pickFile(page, { name: 'small.webp', type: 'image/webp', bytes });
    expect((await photoResult(page)).ok).toBe(true);
    await fillRequired(page);
    await submit(page);
    return lastUpload(page);
  }

  test('a WebP with no metadata is uploaded unchanged', async ({ page }) => {
    await openForm(page);
    const webp = await tinyWebP(page);
    expect((await uploadOf(page, webp)).bytes.equals(webp)).toBe(true);
  });

  test('a colour profile (ICCP) still counts as no metadata', async ({ page }) => {
    await openForm(page);
    const webp = addWebPChunk(await tinyWebP(page), 'ICCP', Buffer.alloc(16));
    expect((await uploadOf(page, webp)).bytes.equals(webp)).toBe(true);
  });

  for (const [label, build] of [
    ['an EXIF chunk', (webp) => addWebPChunk(webp, 'EXIF', Buffer.from('GPS 51.5,-0.1!'))],
    ['an XMP chunk', (webp) => addWebPChunk(webp, 'XMP ', Buffer.from('<x:gps>51.5</x:gps>'))],
    ['a custom chunk', (webp) => addWebPChunk(webp, 'LOCN', Buffer.from('51.50,-0.1'))],
    ['bytes after the RIFF data', (webp) => Buffer.concat([webp, Buffer.from('GPS 51.5,-0.1')])],
  ]) {
    test(`a WebP with ${label} is re-encoded`, async ({ page }) => {
      await openForm(page);
      const webp = build(await tinyWebP(page));
      const upload = await uploadOf(page, webp);
      expect(upload.bytes.equals(webp)).toBe(false);
      expect(upload.bytes.includes('51.5')).toBe(false);
    });
  }
});

// ---------- which files are accepted ----------

test.describe('file checks', () => {
  const accepted = [
    ['image/jpeg', 'dog.jpg'],
    ['image/jpg', 'dog.jpg'],
    ['image/pjpeg', 'dog.jpg'],
    ['', 'dog.jpg'],                         // some Android pickers give no type
    ['', 'dog'],                             // no type, no extension: decoding decides
    ['application/octet-stream', 'dog.jpg'],
  ];
  for (const [type, name] of accepted) {
    test(`accepts a JPEG named ${name} with type "${type}"`, async ({ page }) => {
      await openForm(page);
      const jpeg = await makeImage(page, { type: 'image/jpeg' });
      await pickFile(page, { name, type, bytes: jpeg });
      expect((await photoResult(page)).ok).toBe(true);
    });
  }

  const rejected = [
    ['image/gif', 'dog.gif'],
    ['image/heic', 'dog.heic'],
    ['application/octet-stream', 'dog.heic'],
    ['', 'dog.gif'],
  ];
  for (const [type, name] of rejected) {
    test(`rejects ${name} with type "${type}"`, async ({ page }) => {
      await openForm(page);
      await pickFile(page, { name, type, bytes: Buffer.from('GIF89a') });
      const result = await photoResult(page);
      expect(result.ok).toBe(false);
      expect(result.status).toBe('Please choose a JPEG, PNG or WebP photo.');
      expect(await page.locator('input[name=photo]').evaluate((el) => el.files.length)).toBe(0);
    });
  }

  test('rejects files over 20 MB', async ({ page }) => {
    await openForm(page);
    await pickFile(page, { name: 'big.jpg', type: 'image/jpeg', size: 21 * 1024 * 1024 });
    expect((await photoResult(page)).status).toBe('That photo is over 20 MB. Please choose a smaller one.');
  });

  test('rejects images over 50 megapixels without decoding them', async ({ page }) => {
    await openForm(page);
    await pickFile(page, { name: 'huge.png', type: 'image/png', bytes: bigPng(20000, 20000) });
    expect((await photoResult(page)).status)
      .toBe('That photo is too big to process (20000 × 20000 pixels). Please choose a smaller one.');
  });

  test('accepts images just under 50 megapixels', async ({ page }) => {
    await openForm(page);
    await pickFile(page, { name: 'big.png', type: 'image/png', bytes: bigPng(7000, 7000) });
    expect((await photoResult(page)).ok).toBe(true);
  });

  test('explains when a file can\'t be read', async ({ page }) => {
    await openForm(page);
    await pickFile(page, { name: 'dog.jpg', type: 'image/jpeg', bytes: Buffer.from('not an image') });
    expect((await photoResult(page)).status).toBe("We couldn't read that photo. Please try a different one.");
  });

  test('the empty status message stays rendered for screen readers', async ({ page }) => {
    await openForm(page);
    await expect(page.locator(status)).toHaveText('');
    expect(await page.locator(status).evaluate((el) => getComputedStyle(el).display)).not.toBe('none');
  });
});

// ---------- submitting with a photo ----------

test.describe('submitting', () => {
  test('a submit made while photo A converts sends photo B if B was picked meanwhile', async ({ page }) => {
    await openForm(page, { init: [holdDecoding] });
    const jpeg = await makeImage(page, { type: 'image/jpeg' });
    await fillRequired(page);
    await pickFile(page, { name: 'Alpha.jpg', type: 'image/jpeg', bytes: jpeg });
    await page.click('button[type=submit]');
    await pickFile(page, { name: 'Bravo.jpg', type: 'image/jpeg', bytes: jpeg });
    await releaseDecoding(page);
    await expect(page.locator('.form-note')).toBeVisible();

    expect((await uploads(page)).map((u) => u && u.name)).toEqual(['Bravo.webp']);
  });

  test('repeat clicks while a photo converts submit only once', async ({ page }) => {
    await openForm(page, { init: [holdDecoding] });
    const jpeg = await makeImage(page, { type: 'image/jpeg' });
    await fillRequired(page);
    await pickFile(page, { name: 'Alpha.jpg', type: 'image/jpeg', bytes: jpeg });
    await page.click('button[type=submit]');
    await expect(page.locator('button[type=submit]')).toBeDisabled();
    await page.evaluate(() => {
      const form = document.querySelector('.booking-form');
      form.requestSubmit();
      form.requestSubmit();
    });
    await releaseDecoding(page);
    await expect(page.locator('button[type=submit]')).toBeEnabled();

    expect((await uploads(page)).map((u) => u && u.name)).toEqual(['Alpha.webp']);
  });

  test('if the photo fails while a submit waits, the booking is not sent', async ({ page }) => {
    await openForm(page, { init: [holdDecoding] });
    await fillRequired(page);
    await pickFile(page, { name: 'huge.png', type: 'image/png', bytes: bigPng(20000, 20000) });
    await page.click('button[type=submit]');
    await expect(page.locator('button[type=submit]')).toBeDisabled();
    await releaseDecoding(page);
    await expect(page.locator('button[type=submit]')).toBeEnabled();

    expect(await uploads(page)).toEqual([]);
    await expect(page.locator('.form-note')).toBeHidden();
    await expect(page.locator(status)).toHaveClass(/is-error/);
    await expect(page.locator('input[name=photo]')).toBeFocused();

    // Having seen the error, the customer can still send without a photo.
    await submit(page);
    expect(await uploads(page)).toEqual([null]);
    await expect(page.locator('.form-note')).toBeVisible();
  });

  for (const [label, file, message] of [
    ['wrong type', { name: 'dog.gif', type: 'image/gif', bytes: Buffer.from('GIF89a') },
      'Please choose a JPEG, PNG or WebP photo.'],
    ['too large', { name: 'big.jpg', type: 'image/jpeg', size: 21 * 1024 * 1024 },
      'That photo is over 20 MB. Please choose a smaller one.'],
  ]) {
    test(`a ${label} pick while a submit waits stops the booking`, async ({ page }) => {
      await openForm(page, { init: [holdDecoding] });
      const jpeg = await makeImage(page, { type: 'image/jpeg' });
      await fillRequired(page);
      await pickFile(page, { name: 'Alpha.jpg', type: 'image/jpeg', bytes: jpeg });
      await page.click('button[type=submit]');
      await pickFile(page, file);
      await releaseDecoding(page);
      await expect(page.locator('button[type=submit]')).toBeEnabled();

      expect(await uploads(page)).toEqual([]);
      await expect(page.locator('.form-note')).toBeHidden();
      await expect(page.locator(status)).toHaveText(message);
      await expect(page.locator(status)).toHaveClass(/is-error/);
      await expect(page.locator('input[name=photo]')).toBeFocused();

      // Having seen the error, the customer can still send without a photo.
      await submit(page);
      expect(await uploads(page)).toEqual([null]);
      await expect(page.locator('.form-note')).toBeVisible();
    });
  }

  test('removing the photo leaves it out of the upload', async ({ page }) => {
    await openForm(page);
    await pickFile(page, { name: 'dog.jpg', type: 'image/jpeg', bytes: await makeImage(page, { type: 'image/jpeg' }) });
    await photoResult(page);
    await page.click('.photo-remove');
    await expect(page.locator(status)).toHaveText('Photo removed.');
    await expect(page.locator('.photo-preview')).toBeHidden();

    await fillRequired(page);
    await submit(page);
    expect(await uploads(page)).toEqual([null]);
  });
});

// ---------- browsers that get in the way ----------

test.describe('browser restrictions', () => {
  test('a privacy-blocked canvas rejects the photo instead of uploading a blank one', async ({ page }) => {
    // Firefox resistFingerprinting / Tor Browser: canvas exports come back white.
    await openForm(page, {
      init: [() => {
        const getImageData = CanvasRenderingContext2D.prototype.getImageData;
        CanvasRenderingContext2D.prototype.getImageData = function (...args) {
          const data = getImageData.apply(this, args);
          data.data.fill(255);
          return data;
        };
      }],
    });
    await pickFile(page, { name: 'dog.jpg', type: 'image/jpeg', bytes: await makeImage(page, { type: 'image/jpeg' }) });
    const result = await photoResult(page);
    expect(result.ok).toBe(false);
    expect(result.status).toMatch(/^Your browser's privacy settings stop us preparing photos here\./);
  });

  test('small fingerprinting noise on the canvas is tolerated', async ({ page }) => {
    await openForm(page, {
      init: [() => {
        const getImageData = CanvasRenderingContext2D.prototype.getImageData;
        CanvasRenderingContext2D.prototype.getImageData = function (...args) {
          const data = getImageData.apply(this, args);
          for (let i = 0; i < data.data.length; i++) {
            if (i % 4 !== 3) data.data[i] = Math.max(0, Math.min(255, data.data[i] + (i % 2 ? 6 : -6)));
          }
          return data;
        };
      }],
    });
    await pickFile(page, { name: 'dog.jpg', type: 'image/jpeg', bytes: await makeImage(page, { type: 'image/jpeg' }) });
    expect((await photoResult(page)).ok).toBe(true);
  });

  test('the decoded image is freed even if drawing it fails', async ({ page }) => {
    await openForm(page, {
      init: [() => {
        window.__closed = 0;
        const close = ImageBitmap.prototype.close;
        ImageBitmap.prototype.close = function () { window.__closed++; return close.call(this); };
        const drawImage = CanvasRenderingContext2D.prototype.drawImage;
        CanvasRenderingContext2D.prototype.drawImage = function (...args) {
          if (this.canvas.width <= 2) return drawImage.apply(this, args); // the canvas check
          throw new Error('draw failed');
        };
      }],
    });
    await pickFile(page, { name: 'dog.jpg', type: 'image/jpeg', bytes: await makeImage(page, { type: 'image/jpeg' }) });
    expect((await photoResult(page)).status).toBe("We couldn't read that photo. Please try a different one.");
    expect(await page.evaluate(() => window.__closed)).toBe(1);
  });
});
