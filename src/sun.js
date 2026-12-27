const rad = (deg) => (deg * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

export const BERLIN = { lat: 52.52, lon: 13.405 };

function solar(julianDay) {
  const t = (julianDay - 2451545) / 36525;
  const meanLong = (280.46646 + t * (36000.76983 + t * 0.0003032)) % 360;
  const anomaly = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const eccentricity = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const center =
    Math.sin(rad(anomaly)) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    Math.sin(rad(2 * anomaly)) * (0.019993 - 0.000101 * t) +
    Math.sin(rad(3 * anomaly)) * 0.000289;
  const omega = 125.04 - 1934.136 * t;
  const apparentLong = meanLong + center - 0.00569 - 0.00478 * Math.sin(rad(omega));
  const meanObliquity = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const obliquity = meanObliquity + 0.00256 * Math.cos(rad(omega));
  const declination = deg(Math.asin(Math.sin(rad(obliquity)) * Math.sin(rad(apparentLong))));
  const y = Math.tan(rad(obliquity / 2)) ** 2;
  const eqTime =
    4 *
    deg(
      y * Math.sin(2 * rad(meanLong)) -
        2 * eccentricity * Math.sin(rad(anomaly)) +
        4 * eccentricity * y * Math.sin(rad(anomaly)) * Math.cos(2 * rad(meanLong)) -
        0.5 * y * y * Math.sin(4 * rad(meanLong)) -
        1.25 * eccentricity * eccentricity * Math.sin(2 * rad(anomaly)),
    );
  return { declination, eqTime };
}

// Times for the local calendar day of `date`; null during polar day or night.
export function sunTimes(date, lat = BERLIN.lat, lon = BERLIN.lon) {
  const midnight = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const julianMidnight = midnight / 86400000 + 2440587.5;
  const event = (sign) => {
    let minutes = 720 - 4 * lon;
    for (let i = 0; i < 2; i++) {
      const { declination, eqTime } = solar(julianMidnight + minutes / 1440);
      const cos =
        Math.cos(rad(90.833)) / (Math.cos(rad(lat)) * Math.cos(rad(declination))) -
        Math.tan(rad(lat)) * Math.tan(rad(declination));
      if (cos < -1 || cos > 1) return null;
      minutes = 720 - 4 * (lon + sign * deg(Math.acos(cos))) - eqTime;
    }
    return new Date(midnight + Math.round(minutes * 60000));
  };
  return { sunrise: event(1), sunset: event(-1) };
}
