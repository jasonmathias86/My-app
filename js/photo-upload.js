// Dog photo upload for the booking form
//
// When a customer picks a photo, it is converted to WebP in the browser before
// it is uploaded:
//   1. decode the image (respecting the phone's rotation/EXIF orientation),
//   2. scale it down so the longest side is at most MAX_DIMENSION,
//   3. re-encode it as WebP with <canvas>.
// Re-encoding also drops all photo metadata (GPS location, camera details), so
// a customer's home location never leaves their device.
//
// Browsers that can't encode WebP from a canvas fall back to JPEG. That
// includes Safari, which every iPhone browser uses, so expect JPEG uploads from
// iPhones. Transparency is kept in WebP; the JPEG fallback gets a white
// background.
//
// If a photo is already a WebP with no metadata, isn't resized, and
// re-encoding wouldn't make it smaller, the original is uploaded as it is.
//
// This runs in the browser only. The server should still check the type and
// size of anything it receives, because a client can send whatever it likes.

(function () {
  var MAX_INPUT_BYTES = 20 * 1024 * 1024; // reject originals over 20 MB
  var MAX_DIMENSION = 1600; // px, longest side after resizing
  var WEBP_QUALITY = 0.82;
  var JPEG_QUALITY = 0.85;
  // Decoding needs width × height × 4 bytes of memory, so a small file with huge
  // dimensions (e.g. a 2 MB 20000×20000 PNG) could still crash a phone's tab.
  var MAX_PIXELS = 50 * 1000 * 1000; // ~50 megapixels, about 200 MB decoded
  var ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  var ACCEPTED_EXTENSIONS = /\.(jpe?g|png|webp)$/i;

  var form = document.querySelector('.booking-form');
  if (!form) return;

  var input = form.querySelector('input[name="photo"]');
  var preview = form.querySelector('.photo-preview');
  var previewImg = form.querySelector('.photo-preview img');
  var previewInfo = form.querySelector('.photo-preview-info');
  var removeBtn = form.querySelector('.photo-remove');
  var status = form.querySelector('.photo-status');
  var note = form.querySelector('.form-note');
  var formError = form.querySelector('.form-error');
  var submitBtn = form.querySelector('button[type="submit"]');

  var convertedFile = null; // the converted File, ready to upload
  var conversion = null; // Promise for the conversion in progress, if any
  var previewUrl = null;
  var photoFailed = false; // the latest pick was rejected or failed to convert (see the submit handler)
  var submitting = false; // true while a submit waits on the photo / upload

  // ---------- helpers ----------

  function formatBytes(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' KB';
    // parseFloat drops a trailing ".0", so 20 MB reads "20 MB", not "20.0 MB".
    return parseFloat((bytes / (1024 * 1024)).toFixed(1)) + ' MB';
  }

  function setStatus(message, isError) {
    status.textContent = message || '';
    status.classList.toggle('is-error', Boolean(isError));
  }

  function baseName(filename) {
    var name = filename.replace(/\.[^.]+$/, '');
    return name.replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '') || 'dog-photo';
  }

  // Non-standard names some systems use for JPEG.
  var TYPE_ALIASES = ['image/jpg', 'image/pjpeg'];

  // Accept the three types (and JPEG aliases). Reject any other image type,
  // such as GIF or HEIC. Some file pickers (e.g. Android cloud providers) give
  // no type or a generic one like application/octet-stream: then go by the
  // extension, and if there isn't one, let decoding decide.
  function isAcceptedFile(file) {
    var type = file.type.toLowerCase();
    if (ACCEPTED_TYPES.indexOf(type) !== -1 || TYPE_ALIASES.indexOf(type) !== -1) return true;
    if (type.indexOf('image/') === 0) return false;
    return ACCEPTED_EXTENSIONS.test(file.name) || !/\.[^.]+$/.test(file.name);
  }

  // Read the image's size without decoding its pixels: an <img> parses the
  // header on load but only decodes when it's drawn.
  function readDimensions(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        resolve({ width: img.naturalWidth, height: img.naturalHeight });
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('decode'));
      };
      img.src = url;
    });
  }

  // Decode to something drawImage() accepts. Prefer createImageBitmap (fast,
  // off the main thread in most browsers); fall back to an <img> element.
  function decodeImage(file) {
    if (typeof createImageBitmap === 'function') {
      try {
        return createImageBitmap(file, { imageOrientation: 'from-image' })
          .then(function (bitmap) {
            return {
              source: bitmap,
              width: bitmap.width,
              height: bitmap.height,
              release: function () {
                if (bitmap.close) bitmap.close();
              },
            };
          })
          .catch(function () {
            return decodeWithImgElement(file);
          });
      } catch (e) {
        // Older browsers throw synchronously on the options argument.
      }
    }
    return decodeWithImgElement(file);
  }

  function decodeWithImgElement(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        resolve({
          source: img,
          width: img.naturalWidth,
          height: img.naturalHeight,
          release: function () {
            URL.revokeObjectURL(url);
          },
        });
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('decode'));
      };
      img.src = url;
    });
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise(function (resolve) {
      canvas.toBlob(resolve, type, quality);
    });
  }

  // Chunks a still WebP may contain without carrying anything about the
  // customer: image data, alpha, the extended header and a colour profile.
  var IMAGE_ONLY_CHUNKS = ['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ICCP'];

  // True if the file is a still WebP made only of IMAGE_ONLY_CHUNKS, with
  // nothing after the RIFF data. Walks the chunks rather than trusting the VP8X
  // header flags, and allows only known chunks, so EXIF, XMP, animation,
  // custom chunks and appended bytes all mean the photo gets re-encoded.
  function isMetadataFreeWebP(file) {
    return file.arrayBuffer().then(
      function (buffer) {
        var view = new DataView(buffer);
        function tag(offset) {
          return String.fromCharCode(
            view.getUint8(offset),
            view.getUint8(offset + 1),
            view.getUint8(offset + 2),
            view.getUint8(offset + 3)
          );
        }
        if (buffer.byteLength < 20 || tag(0) !== 'RIFF' || tag(8) !== 'WEBP') return false;
        // The RIFF size must cover exactly the rest of the file.
        if (view.getUint32(4, true) + 8 !== buffer.byteLength) return false;
        var offset = 12;
        while (offset < buffer.byteLength) {
          if (offset + 8 > buffer.byteLength) return false;
          if (IMAGE_ONLY_CHUNKS.indexOf(tag(offset)) === -1) return false;
          var size = view.getUint32(offset + 4, true);
          offset += 8 + size + (size % 2); // chunks are padded to an even length
        }
        return offset === buffer.byteLength;
      },
      function () {
        return false;
      }
    );
  }

  // Some privacy settings (Firefox's resistFingerprinting, Tor Browser) block
  // reading pixels back from a canvas: toBlob() and getImageData() then return
  // a blank white image. Converting would upload that blank instead of the
  // photo, so check once by round-tripping two known pixels through toBlob().
  // Small differences are allowed, since some browsers add fingerprinting noise.
  var canvasCheck = null;
  function canvasReadbackWorks() {
    if (canvasCheck) return canvasCheck;
    var expected = [
      [220, 30, 30],
      [30, 30, 220],
    ]; // a red pixel and a blue pixel
    var canvas = document.createElement('canvas');
    canvas.width = 2;
    canvas.height = 1;
    var ctx = canvas.getContext('2d');
    expected.forEach(function (rgb, x) {
      ctx.fillStyle = 'rgb(' + rgb.join(',') + ')';
      ctx.fillRect(x, 0, 1, 1);
    });
    canvasCheck = canvasToBlob(canvas, 'image/png')
      .then(function (blob) {
        if (!blob) return false;
        return decodeWithImgElement(blob).then(function (decoded) {
          var check = document.createElement('canvas');
          check.width = 2;
          check.height = 1;
          var checkCtx = check.getContext('2d');
          try {
            checkCtx.drawImage(decoded.source, 0, 0);
          } finally {
            decoded.release();
          }
          var pixels = checkCtx.getImageData(0, 0, 2, 1).data;
          return expected.every(function (rgb, x) {
            return rgb.every(function (value, i) {
              return Math.abs(pixels[x * 4 + i] - value) <= 16;
            });
          });
        });
      })
      .catch(function () {
        return false;
      });
    return canvasCheck;
  }

  // Returns a Promise<File> holding the resized WebP (or JPEG fallback).
  function convertToWebP(file) {
    var resized = false;

    return canvasReadbackWorks()
      .then(function (works) {
        if (!works) throw new Error('canvas-blocked');
        return readDimensions(file);
      })
      .then(function (size) {
        if (size.width * size.height > MAX_PIXELS) {
          var error = new Error('dimensions');
          error.size = size;
          throw error;
        }
        return decodeImage(file);
      })
      .then(function (decoded) {
        var scale = Math.min(1, MAX_DIMENSION / Math.max(decoded.width, decoded.height));
        var width = Math.max(1, Math.round(decoded.width * scale));
        var height = Math.max(1, Math.round(decoded.height * scale));
        resized = scale < 1;

        var canvas = document.createElement('canvas');
        var ctx;
        try {
          canvas.width = width;
          canvas.height = height;
          ctx = canvas.getContext('2d');
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(decoded.source, 0, 0, width, height);
        } finally {
          // Free the decoded image even if drawing fails.
          decoded.release();
        }

        return canvasToBlob(canvas, 'image/webp', WEBP_QUALITY).then(function (blob) {
          // A browser that can't encode WebP returns a PNG (or null) instead.
          if (blob && blob.type === 'image/webp') return { blob: blob, ext: 'webp' };
          // JPEG has no transparency: paint white behind the image so
          // transparent areas don't turn black.
          ctx.globalCompositeOperation = 'destination-over';
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, width, height);
          return canvasToBlob(canvas, 'image/jpeg', JPEG_QUALITY).then(function (jpeg) {
            if (!jpeg) throw new Error('encode');
            return { blob: jpeg, ext: 'jpg' };
          });
        });
      })
      .then(function (result) {
        var name = baseName(file.name) + '.' + result.ext;
        var converted = new File([result.blob], name, { type: result.blob.type, lastModified: Date.now() });
        if (resized || converted.size < file.size) return converted;

        // Re-encoding didn't help. Keep the original only if it's a WebP with no
        // metadata; otherwise the re-encode is still needed to strip it.
        return isMetadataFreeWebP(file).then(function (clean) {
          if (!clean) return converted;
          return new File([file], baseName(file.name) + '.webp', { type: 'image/webp', lastModified: Date.now() });
        });
      });
  }

  // ---------- UI ----------

  // keepInput: leave the file input's selection alone (used when a new file
  // was just picked, so the input still shows its name).
  function clearPhoto(keepInput) {
    convertedFile = null;
    conversion = null;
    if (!keepInput) input.value = '';
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    previewImg.removeAttribute('src');
    preview.hidden = true;
  }

  function showPreview(original, converted) {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(converted);
    previewImg.src = previewUrl;
    previewInfo.textContent =
      converted.name + ' · ' + formatBytes(converted.size) + ' (was ' + formatBytes(original.size) + ')';
    preview.hidden = false;
  }

  // Turns down a pick before converting it. It counts as a failed photo, so a
  // submit waiting on an earlier photo stops instead of sending without one.
  function rejectPhoto(message) {
    input.value = '';
    photoFailed = true;
    setStatus(message, true);
  }

  input.addEventListener('change', function () {
    var file = input.files && input.files[0];
    clearPhoto(true);
    photoFailed = false;
    setStatus('');
    if (!file) return;

    if (!isAcceptedFile(file)) {
      return rejectPhoto('Please choose a JPEG, PNG or WebP photo.');
    }
    if (file.size > MAX_INPUT_BYTES) {
      return rejectPhoto('That photo is over ' + formatBytes(MAX_INPUT_BYTES) + '. Please choose a smaller one.');
    }

    setStatus('Preparing your photo…');
    var thisConversion = (conversion = convertToWebP(file)
      .then(function (converted) {
        if (conversion !== thisConversion) return; // a newer pick replaced this one
        convertedFile = converted;
        showPreview(file, converted);
        setStatus('');
      })
      .catch(function (error) {
        if (conversion !== thisConversion) return;
        clearPhoto();
        photoFailed = true;
        if (error.message === 'canvas-blocked') {
          setStatus(
            "Your browser's privacy settings stop us preparing photos here. " +
              'You can send the booking without one, or try another browser.',
            true
          );
        } else if (error.message === 'dimensions') {
          setStatus(
            'That photo is too big to process (' +
              error.size.width +
              ' × ' +
              error.size.height +
              ' pixels). Please choose a smaller one.',
            true
          );
        } else {
          setStatus("We couldn't read that photo. Please try a different one.", true);
        }
      }));
  });

  // Hide the "Thanks!" note and any send error once the customer changes
  // anything after submitting.
  function hideNote() {
    note.textContent = '';
    formError.textContent = '';
  }
  form.addEventListener('input', hideNote);
  form.addEventListener('change', hideNote);

  removeBtn.addEventListener('click', function () {
    hideNote();
    clearPhoto();
    photoFailed = false;
    setStatus('Photo removed.');
    input.focus();
  });

  // Sends the booking. The form is a demo, so for now this sends nothing. To
  // connect it, replace the body with something like:
  //   return fetch('/api/bookings', { method: 'POST', body: data })
  //     .then(function (response) {
  //       if (!response.ok) throw new Error('HTTP ' + response.status);
  //     });
  // (don't set Content-Type; the browser adds the multipart boundary).
  // Resolving shows "Thanks!"; rejecting shows an error. The submit button
  // stays disabled until the promise settles.
  function sendBooking(data) {
    // eslint-disable-line no-unused-vars
    return Promise.resolve();
  }

  // Resolves once no conversion is running. If the customer picks another
  // photo while we wait, the conversion changes, so wait for the new one too.
  function waitForPhoto() {
    var pending = conversion;
    return Promise.resolve(pending).then(function () {
      return conversion !== pending ? waitForPhoto() : null;
    });
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    if (submitting) return; // ignore repeat clicks while one submit is pending
    submitting = true;
    submitBtn.disabled = true;
    hideNote();
    // A failure the customer already saw (the photo was cleared, with an error
    // message) doesn't block this submit: sending without a photo is what the
    // form now shows. Only a failure while this submit waits stops it.
    photoFailed = false;

    waitForPhoto()
      .then(function () {
        if (photoFailed) {
          // The photo they picked couldn't be used. Don't send the booking without
          // it behind their back; the status message says what went wrong.
          input.focus();
          return;
        }
        var data = new FormData(form);
        // Upload the re-encoded photo (or a verified metadata-free WebP), never
        // the raw input.
        if (convertedFile) {
          data.set('photo', convertedFile, convertedFile.name);
        } else {
          data.delete('photo');
        }

        // Setting the text (rather than un-hiding the element) is what makes
        // screen readers announce it.
        return sendBooking(data).then(
          function () {
            note.textContent = note.dataset.message;
          },
          function () {
            formError.textContent = "We couldn't send your booking. Please try again in a moment.";
          }
        );
      })
      .then(done, done);

    function done() {
      submitting = false;
      submitBtn.disabled = false;
    }
  });

  // Everything is set up: from now on the inline onsubmit in index.html leaves
  // the note to this script.
  form.dataset.ready = 'true';
})();
