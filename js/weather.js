// Walk weather: the current weather in Austin from Open-Meteo (free, no key),
// with a line on what it means for a walk. The card stays hidden until a
// usable answer arrives, so with JavaScript off, offline or on any error the
// page simply has no weather card.
//
// Privacy: the request names Austin's fixed coordinates, never the visitor's
// location, but Open-Meteo still sees each visitor's IP address (as Google
// Fonts already does).

(function () {
  var URL =
    'https://api.open-meteo.com/v1/forecast?latitude=30.27&longitude=-97.74' +
    '&current=temperature_2m,weather_code,is_day&temperature_unit=fahrenheit&timezone=America%2FChicago';
  var TIMEOUT_MS = 8000;

  var card = document.querySelector('.weather');
  if (!card) return;
  var now = card.querySelector('.weather-now');
  var advice = card.querySelector('.weather-advice');
  var asOf = card.querySelector('.weather-time');

  // WMO weather codes, as Open-Meteo reports them.
  function describe(code, isDay) {
    if (code === 0) return isDay ? 'sunny' : 'clear';
    if (code === 1) return isDay ? 'mostly sunny' : 'mostly clear';
    if (code === 2) return 'partly cloudy';
    if (code === 3) return 'cloudy';
    if (code === 45 || code === 48) return 'foggy';
    if (code >= 51 && code <= 57) return 'drizzly';
    if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return 'rainy';
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snowy';
    if (code >= 95 && code <= 99) return 'stormy';
    return null;
  }

  function walkAdvice(temperature, code) {
    if (code >= 95 && code <= 99) return "Thunderstorms: we'll wait for them to pass before heading out.";
    if (temperature >= 90) return 'Hot pavement: we walk in the shade, keep it short and bring water.';
    if (temperature <= 35) return 'Cold out: a shorter walk, and a coat for dogs who feel the chill.';
    if (describe(code, true) === 'rainy' || describe(code, true) === 'drizzly') {
      return "Wet out: we'll towel your dog off before we leave.";
    }
    return 'Good walking weather.';
  }

  // "2026-12-05T15:45" (Austin time, as requested) -> "3:45 PM".
  function clockTime(isoLocal) {
    var match = /T(\d{2}):(\d{2})/.exec(isoLocal);
    if (!match) return null;
    var hours = Number(match[1]);
    var suffix = hours < 12 ? 'AM' : 'PM';
    return (hours % 12 || 12) + ':' + match[2] + ' ' + suffix;
  }

  function show(data) {
    var current = data && data.current;
    if (!current) return;
    var temperature = current.temperature_2m;
    var code = current.weather_code;
    if (typeof temperature !== 'number' || !isFinite(temperature) || typeof code !== 'number') return;

    var degrees = Math.round(temperature) + '°F';
    var conditions = describe(code, current.is_day === 1);
    now.textContent = conditions ? degrees + ' and ' + conditions : degrees;
    advice.textContent = walkAdvice(temperature, code);
    var time = clockTime(current.time);
    asOf.textContent = time ? 'As of ' + time + ' Austin time, from Open-Meteo.' : 'From Open-Meteo.';
    card.hidden = false;
  }

  var request = new XMLHttpRequest();
  request.open('GET', URL);
  request.timeout = TIMEOUT_MS;
  request.onload = function () {
    if (request.status < 200 || request.status >= 300) return;
    var data;
    try {
      data = JSON.parse(request.responseText);
    } catch (e) {
      return; // not JSON: leave the card hidden
    }
    show(data);
  };
  // onerror and ontimeout: nothing to do, the card stays hidden.
  request.send();
})();
