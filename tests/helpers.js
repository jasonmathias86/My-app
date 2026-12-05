// Shared helpers for the booking form tests.
//
// Test images are made on the fly (in the browser with <canvas>, or in Node for
// PNGs too big for a canvas), so the repo holds no binary fixtures.

const path = require('path');
const zlib = require('zlib');
const { pathToFileURL } = require('url');
const base = require('@playwright/test');

const { expect } = base;
const PAGE_URL = pathToFileURL(path.join(__dirname, '..', 'index.html')).href;

// Collects the page's uncaught errors. assertNone() fails if there were any.
function watchPageErrors(page) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  return {
    errors,
    assertNone: () => expect(errors, 'uncaught errors in the page').toEqual([]),
  };
}

// js/weather.js asks Open-Meteo for Austin's weather. Tests never reach the
// real service: blockWeather() fails the request (the card then stays
// hidden), and weather.spec.js answers it with routeWeather() instead. A
// route added later takes priority, so routeWeather() overrides the block.
const WEATHER_URL = 'https://api.open-meteo.com/**';

function blockWeather(page) {
  // Its own error code, so a test can tell this block from a real network
  // failure.
  return page.route(WEATHER_URL, (route) => route.abort('blockedbyclient'));
}

// Answers the weather request with `body` (an object is sent as JSON) and
// `status`, as Open-Meteo would, CORS header included. Returns the requests
// it answered.
async function routeWeather(page, body, { status = 200 } = {}) {
  const requests = [];
  await page.route(WEATHER_URL, (route) => {
    requests.push(route.request().url());
    return route.fulfill({
      status,
      headers: { 'access-control-allow-origin': '*' },
      contentType: 'application/json',
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  });
  return requests;
}

// Playwright's `test`, plus a check that fails any test whose page threw an
// uncaught error, so a broken script can't go unnoticed, and the weather
// request blocked so no test depends on the network. Specs that open the page
// import `test` from here.
const test = base.test.extend({
  page: async ({ page }, use) => {
    await blockWeather(page);
    const watch = watchPageErrors(page);
    await use(page);
    watch.assertNone();
  },
});

// ---------- page setup ----------

// Runs in the page before its scripts. Keeps every FormData that could be
// an upload: each one built from the booking form, and any other that gets a
// photo put in it (a regression could build its own and add the original).
// uploads() then reads what each finally holds. Also counts the form's
// submit events.
function recordUploads() {
  window.__formData = [];
  window.__submits = 0;
  var NativeFormData = window.FormData;
  var keep = function (data) {
    if (window.__formData.indexOf(data) === -1) window.__formData.push(data);
  };
  window.FormData = class extends NativeFormData {
    constructor(form, submitter) {
      super(form, submitter);
      if (form && form.classList && form.classList.contains('booking-form')) keep(this);
    }
    set(key, ...rest) {
      if (key === 'photo') keep(this);
      return super.set(key, ...rest);
    }
    append(key, ...rest) {
      if (key === 'photo') keep(this);
      return super.append(key, ...rest);
    }
  };
  document.addEventListener(
    'submit',
    function (event) {
      if (event.target.classList.contains('booking-form')) window.__submits++;
    },
    true
  );
}

// Init script: holds image decoding (createImageBitmap and <img> loads) until
// the test calls releaseDecoding(page), so a test can act while a photo is
// still converting without racing a timer. After the release, decoding runs
// normally.
function holdDecoding() {
  var release;
  var gate = new Promise(function (resolve) {
    release = resolve;
  });
  window.__releaseDecoding = function () {
    release();
  };
  var createImageBitmap = window.createImageBitmap;
  window.createImageBitmap = function () {
    var args = arguments;
    return gate.then(function () {
      return createImageBitmap.apply(window, args);
    });
  };
  var src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  Object.defineProperty(HTMLImageElement.prototype, 'src', {
    configurable: true,
    get: function () {
      return src.get.call(this);
    },
    set: function (value) {
      var img = this;
      gate.then(function () {
        src.set.call(img, value);
      });
    },
  });
}

function releaseDecoding(page) {
  return page.evaluate(() => {
    if (!window.__releaseDecoding) throw new Error('releaseDecoding() needs the holdDecoding init script');
    window.__releaseDecoding();
  });
}

// Opens the page with upload recording plus any extra init scripts.
async function openForm(page, { init = [] } = {}) {
  await page.addInitScript(recordUploads);
  for (const script of init) await page.addInitScript(script);
  await page.goto(PAGE_URL);
}

async function fillRequired(page) {
  await page.fill('input[name=name]', 'Sam');
  await page.fill('input[name=email]', 'sam@example.com');
}

// ---------- picking photos ----------

// Picks a file through a DataTransfer, so the file's MIME type is `type` as
// given (the File constructor only lowercases it), unlike Playwright's
// setInputFiles, which fills in a type from the name. Pass `bytes`, or `size`
// for a zero-filled file made in the page (fast for large sizes).
async function pickFile(page, { name, type = '', bytes, size }) {
  const b64 = bytes ? Buffer.from(bytes).toString('base64') : null;
  await page.evaluate(
    ([name, type, b64, size]) => {
      const data = b64 === null ? new Uint8Array(size) : Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([data], name, { type }));
      const input = document.querySelector('input[name=photo]');
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    },
    [name, type, b64, size]
  );
}

// Makes a JPEG in the page (makeImage options) and picks it. Returns its bytes.
async function pickJpeg(page, name = 'dog.jpg', options = {}) {
  const jpeg = await makeImage(page, { type: 'image/jpeg', ...options });
  await pickFile(page, { name, type: 'image/jpeg', bytes: jpeg });
  return jpeg;
}

// Waits until the picked photo is converted (preview shown) or rejected
// (error shown). Returns { ok, status, info }; info (the preview's name and
// size line) is null unless the photo was converted.
async function photoResult(page) {
  await page.waitForFunction(
    () =>
      !document.querySelector('.photo-preview').hidden ||
      document.querySelector('.photo-status').classList.contains('is-error')
  );
  return page.evaluate(() => ({
    ok: !document.querySelector('.photo-preview').hidden,
    status: document.querySelector('.photo-status').textContent,
    info: document.querySelector('.photo-preview').hidden
      ? null
      : document.querySelector('.photo-preview-info').textContent,
  }));
}

// Clicks submit, checks the form really submitted (the browser blocks an
// invalid form, and then the button never even gets disabled), and waits for
// the submit to finish.
async function submit(page) {
  const before = await page.evaluate(() => window.__submits);
  if (typeof before !== 'number') throw new Error('submit() needs a page opened with openForm()');
  await page.click('button[type=submit]');
  await expect
    .poll(() => page.evaluate(() => window.__submits), {
      message: 'the form did not submit (is it valid?)',
      timeout: 2000,
    })
    .toBeGreaterThan(before);
  await expect(page.locator('button[type=submit]')).toBeEnabled();
}

// The photo in each upload the form built (one per submit that got as far as
// sending): { name, type, size }, or null for none. Throws if an upload holds
// more than one photo.
async function uploads(page) {
  const sent = await page.evaluate(() =>
    window.__formData.map((data) =>
      data.getAll('photo').map((file) => ({ name: file.name, type: file.type, size: file.size }))
    )
  );
  return sent.map((photos, i) => {
    if (photos.length > 1) throw new Error(`upload ${i + 1} holds ${photos.length} photos`);
    return photos[0] || null;
  });
}

// The last upload's photo: its bytes, its pixel size, and the RGBA at each of
// `points` ([x, y] pairs, which must lie inside the image).
async function lastUpload(page, points = []) {
  const result = await page.evaluate(async (points) => {
    const data = window.__formData[window.__formData.length - 1];
    if (!data) throw new Error('no upload was built (did a submit get as far as sending?)');
    const photos = data.getAll('photo');
    if (photos.length !== 1)
      throw new Error(photos.length ? 'the upload holds ' + photos.length + ' photos' : 'no photo was uploaded');
    const file = photos[0];
    const bytes = new Uint8Array(await file.arrayBuffer());
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    for (const [x, y] of points) {
      if (x < 0 || y < 0 || x >= bitmap.width || y >= bitmap.height) {
        throw new Error('point ' + x + ',' + y + ' is outside the ' + bitmap.width + '×' + bitmap.height + ' upload');
      }
    }
    return {
      b64: btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join('')),
      width: bitmap.width,
      height: bitmap.height,
      pixels: points.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data)),
    };
  }, points);
  return { ...result, bytes: Buffer.from(result.b64, 'base64') };
}

// ---------- making test images ----------

// Draws a test image in the browser and encodes it. With `transparent`, only
// a red square in the middle is painted; otherwise the background is green.
// Throws if the canvas can't encode `type` (it would quietly make a PNG).
async function makeImage(page, { type, width = 400, height = 300, quality = 0.9, transparent = false }) {
  const b64 = await page.evaluate(
    async ([type, width, height, quality, transparent]) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!transparent) {
        ctx.fillStyle = '#33aa77';
        ctx.fillRect(0, 0, width, height);
      }
      ctx.fillStyle = '#cc3333';
      ctx.fillRect(width / 4, height / 4, width / 2, height / 2);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, quality));
      if (!blob || blob.type !== type) {
        throw new Error('the canvas cannot encode ' + type + (blob ? ' (it made ' + blob.type + ')' : ''));
      }
      const bytes = new Uint8Array(await blob.arrayBuffer());
      return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
    },
    [type, width, height, quality, transparent]
  );
  return Buffer.from(b64, 'base64');
}

// CRC-32 as PNG uses it (zlib.crc32 only exists from Node 20.15/22.2).
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// An all-black 1-bit greyscale PNG of any size, built in Node. It compresses
// to almost nothing (20000×20000 is about 50 KB), but the raw rows are built
// in memory first: about 50 MB at that size.
function bigPng(width, height) {
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), data])));
    return Buffer.concat([length, Buffer.from(type), data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 1; // bit depth
  // Every row is a filter byte plus pixels, all zero (black).
  const rows = Buffer.alloc((1 + Math.ceil(width / 8)) * height);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Inserts an EXIF block with the given orientation (and a fake GPS note) right
// after a JPEG's start marker.
function withExifOrientation(jpeg, orientation) {
  const tiff = Buffer.alloc(26);
  tiff.write('II*\0', 0, 'latin1'); // little-endian TIFF header
  tiff.writeUInt32LE(8, 4); // first IFD at offset 8
  tiff.writeUInt16LE(1, 8); // one entry
  tiff.writeUInt16LE(0x0112, 10); // tag: Orientation
  tiff.writeUInt16LE(3, 12); // type: SHORT
  tiff.writeUInt32LE(1, 14); // count
  tiff.writeUInt16LE(orientation, 18);
  tiff.writeUInt32LE(0, 22); // no next IFD
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff, Buffer.from('GPS 51.5,-0.1', 'latin1')]);
  const segment = Buffer.alloc(4);
  segment.writeUInt16BE(0xffe1, 0);
  segment.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), segment, payload, jpeg.subarray(2)]);
}

// Appends a RIFF chunk to a WebP and fixes up the RIFF size. The chunk goes
// after the image data with no VP8X header, so the result isn't a valid
// extended WebP: it only exercises isMetadataFreeWebP's chunk walk.
function addWebPChunk(webp, fourcc, data) {
  const header = Buffer.alloc(8);
  header.write(fourcc, 0, 'latin1');
  header.writeUInt32LE(data.length, 4);
  const padding = Buffer.alloc(data.length % 2);
  const out = Buffer.concat([webp, header, data, padding]);
  out.writeUInt32LE(out.length - 8, 4);
  return out;
}

module.exports = {
  test,
  expect,
  watchPageErrors,
  blockWeather,
  routeWeather,
  PAGE_URL,
  holdDecoding,
  releaseDecoding,
  openForm,
  fillRequired,
  pickFile,
  pickJpeg,
  photoResult,
  submit,
  uploads,
  lastUpload,
  makeImage,
  bigPng,
  withExifOrientation,
  addWebPChunk,
  crc32,
};
