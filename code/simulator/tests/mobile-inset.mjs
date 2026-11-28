import assert from 'node:assert/strict';

const target = {widthFraction:.34, heightFraction:.50};

/** Measure the whole map slot, even when an inline credit strip occupies part of it. */
export async function checkMobileInset(page, mapSelector, insetSelector) {
  const measured = await page.evaluate(([mapSelector, insetSelector]) => {
    const host = document.querySelector(mapSelector);
    const map = host.getBoundingClientRect();
    const person = document.querySelector(insetSelector);
    const inset = person.getBoundingClientRect();
    const reading = person.querySelector('.gp-reading,output');
    const range = document.createRange();
    range.selectNodeContents(reading);
    const lines = [...range.getClientRects()];
    const bounds = lines.map(line => [line.left-inset.left, line.top-inset.top, inset.right-line.right, inset.bottom-line.bottom]);
    const fits = lines.length > 0 && lines.every(line => line.width > 0) &&
      bounds.every(edges => edges.every(edge => edge >= -1));
    return { mapWidth:map.width, mapHeight:map.height, width:inset.width, height:inset.height,
      areaFraction:inset.width * inset.height / (map.width * map.height),
      text:reading.textContent, font:parseFloat(getComputedStyle(reading).fontSize), fits, bounds };
  }, [mapSelector, insetSelector]);
  const message = JSON.stringify(measured);
  assert.ok(Math.abs(measured.width - measured.mapWidth*target.widthFraction) <= 2, message);
  assert.ok(Math.abs(measured.height - measured.mapHeight*target.heightFraction) <= 2, message);
  assert.ok(Math.abs(measured.areaFraction - target.widthFraction*target.heightFraction) < .01, message);
  assert.ok(measured.fits && measured.font >= 12, message);
  return measured;
}
