// Shared helpers for the booking form tests.
//
// Test images are made on the fly (in the browser with <canvas>, or in Node for
// PNGs too big for a canvas), so the repo holds no binary fixtures.

const path = require('path');
const zlib = require('zlib');
const { pathToFileURL } = require('url');
const { expect } = require('@playwright/test');

const PAGE_URL = pathToFileURL(path.join(__dirname, '..', 'index.html')).href;

// ---------- page setup ----------

// Runs in the page before its scripts: records every photo the form puts in
// its upload (FormData), so tests can check what would be sent.
function recordUploads() {
  window.__uploads = [];
  var set = FormData.prototype.set;
  FormData.prototype.set = function (key, value, filename) {
    if (key === 'photo') window.__uploads.push(value);
    return set.call(this, key, value, filename);
  };
  var del = FormData.prototype.delete;
  FormData.prototype.delete = function (key) {
    if (key === 'photo') window.__uploads.push(null);
    return del.call(this, key);
  };
}

// Init script: delay image decoding by 400 ms so a test can act while a photo
// is still converting.
function slowDecoding() {
  var delay = function () { return new Promise(function (r) { setTimeout(r, 400); }); };
  var createImageBitmap = window.createImageBitmap;
  window.createImageBitmap = function () {
    var args = arguments;
    return delay().then(function () { return createImageBitmap.apply(window, args); });
  };
  var src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  Object.defineProperty(HTMLImageElement.prototype, 'src', {
    get: function () { return src.get.call(this); },
    set: function (value) { var img = this; setTimeout(function () { src.set.call(img, value); }, 400); },
  });
}

// Opens the page with upload recording plus any extra init scripts.
async function openForm(page, { init = [] } = {}) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(recordUploads);
  for (const script of init) await page.addInitScript(script);
  await page.goto(PAGE_URL);
  return errors;
}

async function fillRequired(page) {
  await page.fill('input[name=name]', 'Sam');
  await page.fill('input[name=email]', 'sam@example.com');
}

// ---------- picking photos ----------

// Picks a file through a DataTransfer, so the file's MIME type is exactly
// `type` (Playwright's setInputFiles fills in a type from the name).
async function pickFile(page, { name, type = '', bytes }) {
  await page.evaluate(([name, type, b64]) => {
    const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([data], name, { type }));
    const input = document.querySelector('input[name=photo]');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, [name, type, Buffer.from(bytes).toString('base64')]);
}

// Waits until the picked photo is converted (preview shown) or rejected
// (error shown). Returns { ok, status, info }.
async function photoResult(page) {
  await page.waitForFunction(() =>
    !document.querySelector('.photo-preview').hidden ||
    document.querySelector('.photo-status').classList.contains('is-error'));
  return page.evaluate(() => ({
    ok: !document.querySelector('.photo-preview').hidden,
    status: document.querySelector('.photo-status').textContent,
    info: document.querySelector('.photo-preview-info').textContent,
  }));
}

// Clicks submit and waits for the submit to finish.
async function submit(page) {
  await page.click('button[type=submit]');
  await expect(page.locator('button[type=submit]')).toBeEnabled();
}

// What each submit put in the upload: a { name, type, size } per photo, or
// null where the photo was left out.
function uploads(page) {
  return page.evaluate(() => window.__uploads.map((file) =>
    file && { name: file.name, type: file.type, size: file.size }));
}

// The last uploaded photo's bytes, its pixel size, and the RGBA of two pixels.
async function lastUpload(page, points = []) {
  const result = await page.evaluate(async (points) => {
    const file = window.__uploads[window.__uploads.length - 1];
    const bytes = new Uint8Array(await file.arrayBuffer());
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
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
async function makeImage(page, { type, width = 400, height = 300, quality = 0.9, transparent = false }) {
  const b64 = await page.evaluate(async ([type, width, height, quality, transparent]) => {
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
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
  }, [type, width, height, quality, transparent]);
  return Buffer.from(b64, 'base64');
}

// A black-and-white PNG of any size, built in Node. 1-bit pixels of one colour
// compress to almost nothing, so even 20000×20000 is about 50 KB.
function bigPng(width, height) {
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type), data])) >>> 0);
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
  tiff.write('II*\0', 0, 'latin1');  // little-endian TIFF header
  tiff.writeUInt32LE(8, 4);           // first IFD at offset 8
  tiff.writeUInt16LE(1, 8);           // one entry
  tiff.writeUInt16LE(0x0112, 10);     // tag: Orientation
  tiff.writeUInt16LE(3, 12);          // type: SHORT
  tiff.writeUInt32LE(1, 14);          // count
  tiff.writeUInt16LE(orientation, 18);
  tiff.writeUInt32LE(0, 22);          // no next IFD
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff, Buffer.from('GPS 51.5,-0.1', 'latin1')]);
  const segment = Buffer.alloc(4);
  segment.writeUInt16BE(0xffe1, 0);
  segment.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), segment, payload, jpeg.subarray(2)]);
}

// Appends a RIFF chunk to a WebP and fixes up the RIFF size.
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
  PAGE_URL,
  slowDecoding,
  openForm,
  fillRequired,
  pickFile,
  photoResult,
  submit,
  uploads,
  lastUpload,
  makeImage,
  bigPng,
  withExifOrientation,
  addWebPChunk,
};
