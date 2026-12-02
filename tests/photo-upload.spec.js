// The dog photo field: in-browser WebP conversion, validation, and what the
// form uploads.

const {
  test, expect, openForm, fillRequired, pickFile, photoResult, submit, uploads, lastUpload,
  makeImage, bigPng, withExifOrientation, addWebPChunk, holdDecoding, releaseDecoding, crc32,
} = require('./helpers');

const status = '.photo-status';

// ---------- local helpers ----------

// Makes a JPEG in the page and picks it. Returns its bytes.
async function pickJpeg(page, name = 'dog.jpg', options = {}) {
  const jpeg = await makeImage(page, { type: 'image/jpeg', ...options });
  await pickFile(page, { name, type: 'image/jpeg', bytes: jpeg });
  return jpeg;
}

// Converts the picked photo, submits, and returns what was uploaded.
async function convertAndUpload(page, points) {
  expect((await photoResult(page)).ok).toBe(true);
  await fillRequired(page);
  await submit(page);
  return lastUpload(page, points);
}

// A low-quality JPEG of random noise: re-encoding it as WebP makes it bigger,
// so the "re-encoding didn't help" path runs.
async function noisyJpeg(page) {
  const b64 = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 400;
    canvas.height = 300;
    const ctx = canvas.getContext('2d');
    const image = ctx.createImageData(400, 300);
    let seed = 1;
    for (let i = 0; i < image.data.length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      image.data[i] = i % 4 === 3 ? 255 : seed & 255;
    }
    ctx.putImageData(image, 0, 0);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.05));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
  });
  return Buffer.from(b64, 'base64');
}

// The chunk tags of a WebP, in order.
function webpChunks(webp) {
  const tags = [];
  for (let offset = 12; offset + 8 <= webp.length;) {
    tags.push(webp.toString('latin1', offset, offset + 4));
    const size = webp.readUInt32LE(offset + 4);
    offset += 8 + size + (size % 2);
  }
  return tags;
}

// Inserts a tEXt chunk (keyword + text) right after a PNG's IHDR.
function withPngText(png, keyword, text) {
  const data = Buffer.from(`${keyword}\0${text}`, 'latin1');
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write('tEXt', 4, 'latin1');
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
  const afterIhdr = 8 + 12 + 13; // signature + IHDR chunk
  return Buffer.concat([png.subarray(0, afterIhdr), chunk, png.subarray(afterIhdr)]);
}

// Init script: makes canvases unable to encode WebP. `result` is what toBlob
// gives instead: 'png' (as Safari does) or 'null'.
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

// ---------- conversion ----------

test.describe('conversion', () => {
  test('a large JPEG is resized to 1600px and uploaded as WebP', async ({ page }) => {
    await openForm(page);
    const jpeg = await pickJpeg(page, 'Biscuit at the park.jpg', { width: 3200, height: 2400 });
    const result = await photoResult(page);
    expect(result.info).toMatch(/^Biscuit-at-the-park\.webp · /);

    const upload = await convertAndUpload(page);
    expect((await uploads(page))[0]).toMatchObject({ name: 'Biscuit-at-the-park.webp', type: 'image/webp' });
    expect([upload.width, upload.height]).toEqual([1600, 1200]);
    expect(upload.bytes.length).toBeLessThan(jpeg.length);
  });

  test('EXIF rotation is applied and the EXIF data (with GPS) is removed', async ({ page }) => {
    await openForm(page);
    const jpeg = withExifOrientation(await makeImage(page, { type: 'image/jpeg', width: 400, height: 300 }), 6);
    expect(jpeg.includes('GPS')).toBe(true);
    await pickFile(page, { name: 'rotated.jpg', type: 'image/jpeg', bytes: jpeg });

    const upload = await convertAndUpload(page);
    expect([upload.width, upload.height]).toEqual([300, 400]); // turned to portrait
    expect(upload.bytes.includes('Exif')).toBe(false);
    expect(upload.bytes.includes('GPS')).toBe(false);
  });

  test('a JPEG with GPS is re-encoded even when that makes it bigger', async ({ page }) => {
    // README: a small JPEG or PNG is always re-encoded, because that's what
    // strips its metadata. Only a clean WebP may be kept as it is.
    await openForm(page);
    const jpeg = withExifOrientation(await noisyJpeg(page), 1);
    expect(jpeg.includes('GPS')).toBe(true);
    await pickFile(page, { name: 'noisy.jpg', type: 'image/jpeg', bytes: jpeg });

    const upload = await convertAndUpload(page);
    expect(upload.bytes.length).toBeGreaterThanOrEqual(jpeg.length); // the "didn't help" path ran
    expect((await uploads(page))[0]).toMatchObject({ name: 'noisy.webp', type: 'image/webp' });
    expect(upload.bytes.includes('Exif')).toBe(false);
    expect(upload.bytes.includes('GPS')).toBe(false);
  });

  test('a PNG\'s text metadata (with GPS) is removed', async ({ page }) => {
    await openForm(page);
    const png = withPngText(await makeImage(page, { type: 'image/png' }), 'Location', 'GPS 51.5,-0.1');
    expect(png.includes('GPS 51.5')).toBe(true);
    await pickFile(page, { name: 'tagged.png', type: 'image/png', bytes: png });

    const upload = await convertAndUpload(page);
    expect((await uploads(page))[0]).toMatchObject({ name: 'tagged.webp', type: 'image/webp' });
    expect(upload.bytes.includes('GPS')).toBe(false);
  });

  test('transparency is kept in WebP', async ({ page }) => {
    await openForm(page);
    const png = await makeImage(page, { type: 'image/png', transparent: true });
    await pickFile(page, { name: 'clear.png', type: 'image/png', bytes: png });

    const upload = await convertAndUpload(page, [[2, 2], [200, 150]]);
    expect((await uploads(page))[0]).toMatchObject({ name: 'clear.webp', type: 'image/webp' });
    expect(upload.pixels[0][3]).toBe(0);   // corner: transparent
    expect(upload.pixels[1][3]).toBe(255); // centre: the red square
  });

  for (const [label, result] of [['gives a PNG (Safari)', 'png'], ['gives nothing', 'null']]) {
    test(`if the WebP encoder ${label}, it falls back to JPEG on white`, async ({ page }) => {
      await openForm(page, { init: [noWebPEncoder(result)] });
      const png = await makeImage(page, { type: 'image/png', transparent: true });
      await pickFile(page, { name: 'clear.png', type: 'image/png', bytes: png });

      const upload = await convertAndUpload(page, [[2, 2], [200, 150]]);
      expect((await uploads(page))[0]).toMatchObject({ name: 'clear.jpg', type: 'image/jpeg' });
      expect(upload.pixels[0].slice(0, 3).every((v) => v > 245)).toBe(true); // corner: white
      expect(upload.pixels[1][0]).toBeGreaterThan(180);                      // centre: still red
      expect(upload.pixels[1][1]).toBeLessThan(90);
    });
  }

  test('if createImageBitmap fails, the photo is decoded with an <img> instead', async ({ page }) => {
    await openForm(page, {
      init: [() => {
        // Fail the script's call (it passes options); leave the helpers' alone.
        const createImageBitmap = window.createImageBitmap;
        window.createImageBitmap = function (source, options) {
          if (options) return Promise.reject(new Error('not supported'));
          return createImageBitmap.call(window, source);
        };
      }],
    });
    await pickJpeg(page, 'dog.jpg', { width: 400, height: 300 });

    const upload = await convertAndUpload(page);
    expect((await uploads(page))[0]).toMatchObject({ name: 'dog.webp', type: 'image/webp' });
    expect([upload.width, upload.height]).toEqual([400, 300]);
  });

  test('a name with no usable characters is uploaded as dog-photo', async ({ page }) => {
    await openForm(page);
    await pickJpeg(page, '???.jpg');
    await convertAndUpload(page);
    expect((await uploads(page))[0]).toMatchObject({ name: 'dog-photo.webp' });
  });
});

// ---------- keeping small WebPs as they are ----------

test.describe('small WebPs that re-encoding would make bigger', () => {
  // A very low-quality WebP: re-encoding at quality 0.82 makes it bigger.
  const tinyWebP = (page) => makeImage(page, { type: 'image/webp', quality: 0.05 });

  async function uploadOf(page, bytes) {
    await pickFile(page, { name: 'small.webp', type: 'image/webp', bytes });
    return convertAndUpload(page);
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

  test('a transparent WebP (VP8X, ALPH, VP8) is uploaded unchanged', async ({ page }) => {
    await openForm(page);
    const webp = await makeImage(page, { type: 'image/webp', quality: 0.05, transparent: true });
    expect(webpChunks(webp)).toEqual(expect.arrayContaining(['VP8X', 'ALPH', 'VP8 ']));
    expect((await uploadOf(page, webp)).bytes.equals(webp)).toBe(true);
  });

  test('a lossless WebP (VP8L) is uploaded unchanged', async ({ page }) => {
    await openForm(page);
    const webp = await makeImage(page, { type: 'image/webp', quality: 1, width: 16, height: 16, transparent: true });
    expect(webpChunks(webp)).toContain('VP8L');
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
      // Not smaller than the original, so the metadata check (not the size
      // shortcut) is what decided.
      expect(upload.bytes.length).toBeGreaterThanOrEqual(webp.length);
      expect(upload.bytes.equals(webp)).toBe(false);
      expect(upload.bytes.includes('51.5')).toBe(false);
    });
  }

  test('a WebP with a partial chunk inside the RIFF data is not uploaded', async ({ page }) => {
    // The RIFF size is fixed up to include the extra bytes. Chromium's decoder
    // rejects such a file before isMetadataFreeWebP sees it; other browsers
    // may not, and then the chunk walk must catch it.
    await openForm(page);
    const webp = Buffer.concat([await tinyWebP(page), Buffer.from('ICCP51', 'latin1')]);
    webp.writeUInt32LE(webp.length - 8, 4);
    await pickFile(page, { name: 'small.webp', type: 'image/webp', bytes: webp });
    expect((await photoResult(page)).ok).toBe(false);
    await fillRequired(page);
    await submit(page);
    expect(await uploads(page)).toEqual([null]);
  });

  test('a clean WebP over 1600px is still resized', async ({ page }) => {
    await openForm(page);
    const webp = await makeImage(page, { type: 'image/webp', quality: 0.05, width: 2000, height: 1500 });
    const upload = await uploadOf(page, webp);
    expect([upload.width, upload.height]).toEqual([1600, 1200]);
  });
});

// ---------- which files are accepted ----------

test.describe('file checks', () => {
  const accepted = [
    ['image/jpeg', 'dog.jpg'],
    ['image/jpg', 'dog.jpg'],
    ['image/pjpeg', 'dog.jpg'],
    ['', 'dog.jpg'],                         // some Android pickers give no type
    ['', 'dog.jpeg'],
    ['', 'DOG.JPG'],
    ['', 'dog.png'],
    ['', 'dog.webp'],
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
    await pickFile(page, { name: 'big.jpg', type: 'image/jpeg', size: 20 * 1024 * 1024 + 1 });
    expect((await photoResult(page)).status).toBe('That photo is over 20 MB. Please choose a smaller one.');
  });

  test('a file of exactly 20 MB passes the size check', async ({ page }) => {
    // It's all zeros, so decoding then fails: the point is which message.
    await openForm(page);
    await pickFile(page, { name: 'big.jpg', type: 'image/jpeg', size: 20 * 1024 * 1024 });
    expect((await photoResult(page)).status).toBe("We couldn't read that photo. Please try a different one.");
  });

  test('rejects images over 50 megapixels without decoding them', async ({ page }) => {
    await openForm(page, {
      init: [() => {
        window.__decodes = 0;
        const createImageBitmap = window.createImageBitmap;
        window.createImageBitmap = function () { window.__decodes++; return createImageBitmap.apply(window, arguments); };
      }],
    });
    await pickFile(page, { name: 'huge.png', type: 'image/png', bytes: bigPng(20000, 20000) });
    expect((await photoResult(page)).status)
      .toBe('That photo is too big to process (20000 × 20000 pixels). Please choose a smaller one.');
    expect(await page.evaluate(() => window.__decodes)).toBe(0);
  });

  test('rejects images just over 50 megapixels', async ({ page }) => {
    await openForm(page);
    await pickFile(page, { name: 'big.png', type: 'image/png', bytes: bigPng(7100, 7100) }); // 50.4 MP
    expect((await photoResult(page)).status)
      .toBe('That photo is too big to process (7100 × 7100 pixels). Please choose a smaller one.');
  });

  test('accepts images just under 50 megapixels', async ({ page }) => {
    await openForm(page);
    await pickFile(page, { name: 'big.png', type: 'image/png', bytes: bigPng(7000, 7000) }); // 49 MP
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
    await fillRequired(page);
    await pickJpeg(page, 'Alpha.jpg');
    await page.click('button[type=submit]');
    await pickJpeg(page, 'Bravo.jpg');
    await releaseDecoding(page);
    await expect(page.locator('.form-note')).toBeVisible();

    expect((await uploads(page)).map((u) => u && u.name)).toEqual(['Bravo.webp']);
  });

  test('repeat clicks while a photo converts submit only once', async ({ page }) => {
    await openForm(page, { init: [holdDecoding] });
    await fillRequired(page);
    await pickJpeg(page, 'Alpha.jpg');
    await page.click('button[type=submit]');
    await expect(page.locator('button[type=submit]')).toBeDisabled();
    await page.evaluate(() => {
      const form = document.querySelector('.booking-form');
      form.requestSubmit();
      form.requestSubmit();
    });
    expect(await page.evaluate(() => window.__submits)).toBe(3); // the repeats really fired
    await releaseDecoding(page);
    await expect(page.locator('button[type=submit]')).toBeEnabled();

    expect((await uploads(page)).map((u) => u && u.name)).toEqual(['Alpha.webp']);
  });

  // Each case: what is picked before the submit, what (if anything) is picked
  // while it waits, and the message that stops the booking.
  for (const [label, first, second, message] of [
    ['the photo fails', { name: 'huge.png', type: 'image/png', bytes: bigPng(20000, 20000) }, null,
      'That photo is too big to process (20000 × 20000 pixels). Please choose a smaller one.'],
    ['a wrong-type photo is picked', 'jpeg', { name: 'dog.gif', type: 'image/gif', bytes: Buffer.from('GIF89a') },
      'Please choose a JPEG, PNG or WebP photo.'],
    ['a too-large photo is picked', 'jpeg', { name: 'big.jpg', type: 'image/jpeg', size: 21 * 1024 * 1024 },
      'That photo is over 20 MB. Please choose a smaller one.'],
  ]) {
    test(`if ${label} while a submit waits, the booking is not sent`, async ({ page }) => {
      await openForm(page, { init: [holdDecoding] });
      await fillRequired(page);
      if (first === 'jpeg') await pickJpeg(page, 'Alpha.jpg');
      else await pickFile(page, first);
      await page.click('button[type=submit]');
      await expect(page.locator('button[type=submit]')).toBeDisabled();
      if (second) await pickFile(page, second);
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
    await pickJpeg(page);
    expect((await photoResult(page)).ok).toBe(true);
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
    await pickJpeg(page);
    const result = await photoResult(page);
    expect(result.ok).toBe(false);
    expect(result.status).toMatch(/^Your browser's privacy settings stop us preparing photos here\./);

    // The booking can still be sent, without the photo.
    await fillRequired(page);
    await submit(page);
    expect(await uploads(page)).toEqual([null]);
  });

  test('the canvas check runs once per page, not once per photo', async ({ page }) => {
    await openForm(page, {
      init: [() => {
        window.__canvasChecks = 0;
        const toBlob = HTMLCanvasElement.prototype.toBlob;
        HTMLCanvasElement.prototype.toBlob = function (...args) {
          if (this.width === 2 && this.height === 1) window.__canvasChecks++;
          return toBlob.apply(this, args);
        };
      }],
    });
    await pickJpeg(page, 'one.jpg');
    expect((await photoResult(page)).ok).toBe(true);
    await pickJpeg(page, 'two.jpg');
    expect((await photoResult(page)).info).toMatch(/^two\.webp/);
    expect(await page.evaluate(() => window.__canvasChecks)).toBe(1);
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
    await pickJpeg(page);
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
    await pickJpeg(page);
    expect((await photoResult(page)).status).toBe("We couldn't read that photo. Please try a different one.");
    expect(await page.evaluate(() => window.__closed)).toBe(1);
  });
});
